// vimwasm.js: Run Vim, built for WebAssembly, in a web page.
//
// Usage:
//	import { VimWasm } from './vimwasm.js';
//	const vim = new VimWasm({ terminal: term });
//	await vim.start();
//
// "term" is an xterm.js Terminal, or any object with the same write(),
// onData(), onBinary() and onResize() methods and "cols" and "rows"
// properties.  See README.md for the options.

import createVim from './vim.js';

const HOME = '/home/web_user';

function dirname(path) {
  return path.slice(0, path.lastIndexOf('/')) || '/';
}

// Turn an error from the Emscripten file system into a message.
export function fsError(e) {
  return e?.errno ? `File system error ${e.errno}` : String(e);
}

// Turn a BCP 47 language tag, such as 'pt-BR', into a locale name for Vim,
// such as 'pt_BR.UTF-8'.  Returns undefined when that is not possible.
export function vimLocale(tag) {
  const m = /^([a-z]{2,3})(?:-([a-z]{4}))?(?:-([a-z]{2}|\d{3}))?(?:-.*)?$/i
    .exec(tag ?? '');
  if (!m) {
    return undefined;
  }
  const lang = m[1].toLowerCase();
  const script = m[2]?.toLowerCase();
  let region = m[3]?.toUpperCase();
  if (lang == 'zh') {
    // Only Simplified (zh_CN) and Traditional (zh_TW) Chinese exist.
    region = script == 'hant' ||
      (!script && ['TW', 'HK', 'MO'].includes(region)) ? 'TW' : 'CN';
  }
  return (region ? `${lang}_${region}` : lang) + '.UTF-8';
}

// Start Vim in the current thread, which can be the main thread or a worker.
// Returns the Emscripten module.
//
// "options":
//	args		list of command line arguments for Vim
//	files		object with files to create: {path: contents}
//	cwd		directory to start Vim in, default is the home directory
//	env		object with environment variables, overrules "lang"
//	lang		language as a BCP 47 tag, e.g. 'de-DE', used to set
//			$LANG; default is navigator.language
//	persistent	keep the home directory in the IndexedDB of the browser
//	cols, rows	size of the terminal
// "host":
//	output(bytes)	called for terminal output, "bytes" is a Uint8Array
//	exit(status)	called when Vim has exited
export async function runVim(options, host) {
  let persistTimer = 0;
  let persistBusy = false;
  let Module;

  // Write changes in the home directory to the IndexedDB.
  const save = () => new Promise((resolve) => {
    persistBusy = true;
    Module.FS.syncfs(false, () => {
      persistBusy = false;
      resolve();
    });
  });

  Module = await createVim({
    // The C library reads the environment before createVim() returns.
    preRun: [(mod) => {
      const locale = vimLocale(options.lang ?? globalThis.navigator?.language);
      if (locale) {
        mod.ENV.LANG = locale;
      }
      Object.assign(mod.ENV, options.env);
    }],
    vimOutput: (bytes) => {
      host.output(bytes);
      // Vim writing to the terminal means something happened, save changed
      // files once Vim is idle again.
      if (options.persistent && !persistTimer) {
        persistTimer = setTimeout(() => {
          persistTimer = 0;
          if (!persistBusy) {
            save();
          }
        }, 1000);
      }
    },
    onExit: async (status) => {
      if (options.persistent) {
        clearTimeout(persistTimer);
        await save();
      }
      host.exit(status);
    },
  });
  const FS = Module.FS;

  if (options.persistent) {
    FS.mount(Module.IDBFS, {}, HOME);
    await new Promise((resolve) => FS.syncfs(true, resolve));
  }
  for (const [path, contents] of Object.entries(options.files ?? {})) {
    FS.mkdirTree(dirname(path));
    FS.writeFile(path, contents);
  }
  FS.chdir(options.cwd ?? HOME);
  Module.vimResize(options.cols ?? 80, options.rows ?? 24);

  // With JSPI this returns a Promise, which is resolved when main() returns.
  // Vim calls exit() instead, which ends up in onExit().
  Promise.resolve(Module.callMain(options.args ?? [])).catch((e) => {
    if (e?.name != 'ExitStatus') {
      console.error(e);
      host.exit(-1);
    }
  });
  return Module;
}

export class VimWasm {
  // "options" are the ones for runVim() plus:
  //	terminal	the xterm.js Terminal to use
  //	worker		false to run Vim in the main thread instead of in a
  //			Web Worker
  //	workerUrl	URL of the worker script
  //	onExit(status)	called when Vim has exited
  constructor(options = {}) {
    this.options = options;
    this.terminal = options.terminal;
    this.worker = null;
    this.module = null;
    this.requests = new Map();
    this.lastRequest = 0;
    this.disposables = [];
  }

  // Check that the browser supports what is needed to run Vim.
  static isSupported() {
    return typeof WebAssembly == 'object' && 'Suspending' in WebAssembly;
  }

  async start() {
    if (!VimWasm.isSupported()) {
      throw new Error('This browser does not support WebAssembly with JSPI');
    }
    const term = this.terminal;
    const { terminal, onExit, worker, workerUrl, ...options } = this.options;
    // A worker may have a different navigator.language, use the one of the
    // page.
    options.lang ??= navigator.language;
    if (term) {
      options.cols = term.cols;
      options.rows = term.rows;
      this.disposables = [
        term.onData((data) => this.input(data)),
        // Mouse events that are not valid UTF-8, one byte per character.
        term.onBinary((data) =>
          this.input(Uint8Array.from(data, (c) => c.charCodeAt(0)))),
        term.onResize(({ cols, rows }) => this.resize(cols, rows)),
      ];
    }
    const host = {
      output: (bytes) => this.terminal?.write(bytes),
      exit: (status) => this.exited(status),
    };

    if (worker === false) {
      this.module = await runVim(options, host);
      return;
    }
    this.worker = new Worker(
      workerUrl ?? new URL('./vimwasm_worker.js', import.meta.url),
      { type: 'module' });
    await new Promise((resolve, reject) => {
      this.worker.onerror = (e) => reject(new Error(e.message));
      this.worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'output': host.output(data.bytes); break;
          case 'exit': host.exit(data.status); break;
          case 'started': resolve(); break;
          case 'error': reject(new Error(data.message)); break;
          case 'result': {
            const request = this.requests.get(data.id);
            this.requests.delete(data.id);
            if (data.error) {
              request.reject(new Error(data.error));
            } else {
              request.resolve(data.value);
            }
            break;
          }
        }
      };
      this.worker.postMessage({ type: 'start', options });
    });
  }

  // Pass typed text to Vim, "data" is a string or a Uint8Array.
  input(data) {
    if (this.worker) {
      this.worker.postMessage({ type: 'input', data });
    } else {
      this.module?.vimInput(data);
    }
  }

  // Tell Vim the size of the terminal.
  resize(cols, rows) {
    if (this.worker) {
      this.worker.postMessage({ type: 'resize', cols, rows });
    } else {
      this.module?.vimResize(cols, rows);
    }
  }

  // Read a file from the file system of Vim.  Returns a Promise for a
  // Uint8Array, or for a string when "encoding" is 'utf8'.
  readFile(path, encoding = 'binary') {
    return this.fsCall('readFile', [path, { encoding }]);
  }

  // Write a file in the file system of Vim, "contents" is a string or a
  // Uint8Array.  Returns a Promise.
  writeFile(path, contents) {
    return this.fsCall('writeFile', [path, contents]);
  }

  fsCall(method, args) {
    if (this.worker) {
      return new Promise((resolve, reject) => {
        const id = ++this.lastRequest;
        this.requests.set(id, { resolve, reject });
        this.worker.postMessage({ type: 'fs', id, method, args });
      });
    }
    return new Promise((resolve, reject) => {
      try {
        resolve(this.module.FS[method](...args));
      } catch (e) {
        reject(new Error(fsError(e)));
      }
    });
  }

  exited(status) {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
    this.worker?.terminate();
    this.worker = null;
    this.module = null;
    this.options.onExit?.(status);
  }
}
