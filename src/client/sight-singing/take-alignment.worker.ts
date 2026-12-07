import { alignSingingTake } from './take-alignment';

self.onmessage = ({ data }: MessageEvent<Parameters<typeof alignSingingTake>>) => {
  self.postMessage(alignSingingTake(...data));
};
