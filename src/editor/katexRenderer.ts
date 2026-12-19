import katex from "katex";
import "katex/dist/katex.min.css";
import "katex/contrib/mhchem";

export const typeset = katex.renderToString;
