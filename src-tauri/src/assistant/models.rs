//! Project only model/effort IDs, labels and Fast support. Never forward
//! config layers, provider credentials, accounts or arbitrary ACP controls.
use super::{Failure, Provider};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    pub model: String,
    pub effort: Option<String>,
    // None keeps clients without speed selection compatible.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fast: Option<bool>,
}

pub(super) enum Task<'a> {
    Models(Option<String>),
    Chat(&'a str, Choice),
}

#[derive(Debug, PartialEq)]
pub(super) enum Reply {
    Models(Catalog),
    Text(String),
}

impl Reply {
    pub fn models(self) -> Result<Catalog, Failure> {
        match self {
            Reply::Models(c) if !c.models.is_empty() => Ok(c),
            Reply::Models(_) => Err(Failure::Empty),
            _ => Err(Failure::Protocol),
        }
    }

    pub fn text(self) -> Result<String, Failure> {
        match self {
            Reply::Text(s) => Ok(s),
            _ => Err(Failure::Protocol),
        }
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && id.trim() == id
        && !id.starts_with(['-', '/', '.'])
        && !id.contains("..")
        && id
            .chars()
            .all(|c| c.is_alphanumeric() || " _-./:@+[]()#,".contains(c))
}

fn claude_effort(id: &str) -> bool {
    matches!(id, "low" | "medium" | "high" | "xhigh" | "max")
}

impl Choice {
    pub(super) fn validate(&self, provider: Provider) -> Result<(), Failure> {
        if (!self.model.is_empty() && !valid_id(&self.model))
            || (self.fast.is_some() && (provider != Provider::Codex || self.model.is_empty()))
            || self.effort.as_ref().is_some_and(|level| {
                self.model.is_empty()
                    || !valid_id(level)
                    || level.len() > 64
                    || (provider == Provider::Claude && !claude_effort(level))
            })
        {
            return Err(Failure::Selection);
        }
        Ok(())
    }
}

impl Task<'_> {
    pub(super) fn validate(&self, provider: Provider) -> Result<(), Failure> {
        match self {
            Self::Models(Some(m)) if !valid_id(m) => Err(Failure::Selection),
            Self::Chat(_, choice) => choice.validate(provider),
            _ => Ok(()),
        }
    }

    pub(super) fn model(&self) -> Option<&str> {
        match self {
            Self::Models(model) => model.as_deref(),
            Self::Chat(_, choice) => Some(choice.model.as_str()).filter(|m| !m.is_empty()),
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub(super) struct Level {
    pub id: String,
    pub name: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Model {
    pub id: String,
    pub name: String,
    pub efforts: Vec<Level>,
    pub default_effort: Option<String>,
    pub supports_fast: bool,
    // Only session-scoped agents need a second lookup for a different model.
    pub dynamic: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub(super) current_model: String,
    pub(super) models: Vec<Model>,
}

fn name(value: &Value, fallback: &str) -> String {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
        .unwrap_or(fallback)
        .to_owned()
}

fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn level(id: &str, label: &Value) -> Option<Level> {
    (id.len() <= 64 && valid_id(id)).then(|| Level {
        id: id.to_owned(),
        name: name(label, id),
    })
}

impl Model {
    fn new(id: &str, label: &Value) -> Option<Self> {
        valid_id(id).then(|| Self {
            id: id.to_owned(),
            name: name(label, id),
            efforts: Vec::new(),
            default_effort: None,
            supports_fast: false,
            dynamic: false,
        })
    }
    fn select(&mut self, current: Option<&str>) {
        self.default_effort = current
            .filter(|id| self.efforts.iter().any(|level| level.id == *id))
            .map(str::to_owned);
    }
}

pub(super) fn is_fast_tier(id: &Value) -> bool {
    matches!(id.as_str(), Some("priority" | "fast"))
}

fn codex_has_fast(model: &Value) -> bool {
    // Use protocol IDs, since display names and descriptions may be localized.
    // Older servers used additionalSpeedTiers.
    if model["serviceTiers"].is_null() {
        array(&model["additionalSpeedTiers"])
            .iter()
            .any(is_fast_tier)
    } else {
        array(&model["serviceTiers"])
            .iter()
            .any(|tier| is_fast_tier(&tier["id"]))
    }
}

impl Catalog {
    pub(super) fn model(&self, id: &str) -> Option<&Model> {
        self.models.iter().find(|m| m.id == id)
    }

    fn build(current: Option<&str>, rows: impl Iterator<Item = Model>) -> Self {
        let mut seen = std::collections::HashSet::new();
        let models: Vec<_> = rows
            .filter(|m| seen.insert(m.id.clone()))
            .take(512)
            .collect();
        let current_model = current
            .filter(|id| seen.contains(*id))
            .or_else(|| models.first().map(|m| m.id.as_str()))
            .unwrap_or_default()
            .to_owned();
        Self {
            current_model,
            models,
        }
    }

    pub fn codex(items: &[Value], config: &Value) -> Self {
        let configured = config["model"].as_str().filter(|id| valid_id(id));
        let default = items
            .iter()
            .find(|item| item["isDefault"] == true)
            .and_then(|v| v["model"].as_str());
        let current = configured.or(default);
        let mut result = Self::build(
            current,
            items
                .iter()
                .filter(|v| v["hidden"] != true)
                .filter_map(|v| {
                    let id = v["model"].as_str().or_else(|| v["id"].as_str())?;
                    let mut m = Model::new(id, &v["displayName"])?;
                    m.supports_fast = config["features"]["fast_mode"] != false && codex_has_fast(v);
                    m.efforts = array(&v["supportedReasoningEfforts"])
                        .iter()
                        .filter_map(|row| level(row["reasoningEffort"].as_str()?, &Value::Null))
                        .take(32)
                        .collect();
                    let chosen = config["model_reasoning_effort"]
                        .as_str()
                        .filter(|_| current == Some(id));
                    m.select(chosen);
                    if m.default_effort.is_none() {
                        m.select(v["defaultReasoningEffort"].as_str());
                    }
                    Some(m)
                }),
        );
        // A custom provider may configure an ID outside the public catalog.
        if let Some(id) = configured.filter(|id| result.model(id).is_none()) {
            if let Some(row) = Model::new(id, &Value::Null) {
                result.current_model = id.into();
                result.models.insert(0, row);
            }
        }
        result
    }

    pub fn claude(init: &Value) -> Self {
        let current = init["model"].as_str().or(Some("default"));
        Self::build(
            current,
            array(&init["models"]).iter().filter_map(|v| {
                let id = v["value"].as_str()?;
                let label = if id == "default" && v["resolvedModel"].is_string() {
                    &v["resolvedModel"]
                } else {
                    &v["displayName"]
                };
                let mut m = Model::new(id, label)?;
                m.efforts = array(&v["supportedEffortLevels"])
                    .iter()
                    .filter_map(|val| val.as_str())
                    .filter(|s| claude_effort(s))
                    .filter_map(|s| level(s, &Value::Null))
                    .collect();
                m.select(v["defaultEffortLevel"].as_str());
                Some(m)
            }),
        )
    }

    pub fn acp(session: &Value) -> Self {
        if let Some(control) = option(session, "model") {
            let current = control["currentValue"].as_str();
            let thought = option(session, "thought_level");
            let mut out = Self::build(
                current,
                entries(control).filter_map(|v| {
                    let id = v["value"].as_str()?;
                    Model::new(id, &v["name"])
                }),
            );
            for m in &mut out.models {
                m.dynamic = m.id != out.current_model;
                if !m.dynamic {
                    if let Some(t) = thought {
                        m.efforts = entries(t)
                            .filter_map(|v| level(v["value"].as_str()?, &v["name"]))
                            .take(32)
                            .collect();
                        m.select(t["currentValue"].as_str());
                    }
                }
            }
            return out;
        }
        let legacy = &session["models"];
        Self::build(
            legacy["currentModelId"].as_str(),
            array(&legacy["availableModels"])
                .iter()
                .filter_map(|v| Model::new(v["modelId"].as_str()?, &v["name"])),
        )
    }
}

// Select controls can group their entries, for example by model vendor.
pub(super) fn entries(control: &Value) -> impl Iterator<Item = &Value> {
    array(&control["options"]).iter().flat_map(|v| {
        v["options"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(std::slice::from_ref(v))
    })
}

pub(super) fn option<'a>(session: &'a Value, kind: &str) -> Option<&'a Value> {
    session["configOptions"].get(option_index(session, kind)?)
}

pub(super) fn option_index(session: &Value, kind: &str) -> Option<usize> {
    array(&session["configOptions"]).iter().position(|v| {
        let id = v["id"].as_str().unwrap_or("");
        let category = v["category"].as_str().unwrap_or("");
        if v["type"] != "select" || !valid_id(id) {
            return false;
        }
        // The native adapter can request plan mode. The model catalog
        // must never expose a mode as a model or thinking selector.
        if category == "mode" || id == "mode" {
            return kind == "mode" && id != "model" && matches!(category, "" | "mode");
        }
        match kind {
            "model" => category == "model" || (category.is_empty() && id == "model"),
            "thought_level" => {
                category == "thought_level"
                    || (category.is_empty()
                        && matches!(
                            id,
                            "thinking" | "effort" | "reasoning_effort" | "thought_level"
                        ))
            }
            _ => false,
        }
    })
}
