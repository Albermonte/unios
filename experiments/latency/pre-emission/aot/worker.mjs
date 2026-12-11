import { prepare } from './prepare.mjs';

self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ result: await prepare(data) });
  }
  catch (error) { self.postMessage({ error: String(error) }); }
};
