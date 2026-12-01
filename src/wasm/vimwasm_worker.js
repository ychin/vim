// vimwasm_worker.js: Web Worker that runs Vim, used by vimwasm.js.

import { runVim, fsError } from './vimwasm.js';

let Module = null;

self.onmessage = async ({ data }) => {
  switch (data.type) {
    case 'start':
      try {
        Module = await runVim(data.options, {
          output: (bytes) =>
            self.postMessage({ type: 'output', bytes }, [bytes.buffer]),
          exit: (status) => self.postMessage({ type: 'exit', status }),
        });
        self.postMessage({ type: 'started' });
      } catch (e) {
        self.postMessage({ type: 'error', message: String(e) });
      }
      break;
    case 'input':
      Module?.vimInput(data.data);
      break;
    case 'resize':
      Module?.vimResize(data.cols, data.rows);
      break;
    case 'fs':
      try {
        const value = Module.FS[data.method](...data.args);
        self.postMessage({ type: 'result', id: data.id, value });
      } catch (e) {
        self.postMessage({ type: 'result', id: data.id, error: fsError(e) });
      }
      break;
  }
};
