import { prepareEditions, type PresentationSource } from "./presentationSource";

self.onmessage = ({ data }: MessageEvent<PresentationSource>) => {
  self.postMessage(prepareEditions(data));
};
