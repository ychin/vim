// vim_library.js: Emscripten JavaScript library for Vim, the counterpart of
// src/os_wasm.c.  It is linked in with "--js-library".
//
// It connects Vim to a terminal that is implemented in JavaScript:
// - What Vim writes to the terminal is passed to Module.vimOutput(bytes),
//   "bytes" is a Uint8Array.
// - Module.vimInput(data) is to be called for what the user typed, "data" is a
//   string or a Uint8Array.
// - Module.vimResize(cols, rows) is to be called when the terminal size
//   changed and once before starting Vim.
//
// See wasm/README.md for the overview.

addToLibrary({
  $VimHost__deps: ['$TTY', '$FS', '$ENV', 'raise'],
  $VimHost__postset: 'VimHost.init();',
  $VimHost: {
    // Input that Vim did not read yet: Uint8Array chunks and the read position
    // in the first one.
    chunks: [],
    offset: 0,
    // Terminal size.
    cols: 80,
    rows: 24,
    // When Vim is waiting for input or sleeping: function to resume it, and
    // whether it is sleeping: typed text is ignored then, except CTRL-C.
    wake: null,
    sleeping: false,

    init() {
      // All terminal I/O goes through the TTY device of the Emscripten file
      // system, which is used for stdin, stdout and stderr.  Replace the line
      // based implementation with a raw one.
      TTY.stream_ops.read = (stream, buffer, offset, length) => {
        var n = VimHost.read(buffer, offset, length);
        if (!n && length) {
          throw new FS.ErrnoError({{{ cDefs.EAGAIN }}});
        }
        return n;
      };
      TTY.stream_ops.write = (stream, buffer, offset, length) => {
        if (length) {
          // Make a copy, "buffer" is a view on the WebAssembly memory.  It can
          // be an Int8Array, the terminal needs unsigned bytes.
          VimHost.output(new Uint8Array(buffer.buffer,
                                 buffer.byteOffset + offset, length).slice());
        }
        return length;
      };
      var winsize = () => [VimHost.rows, VimHost.cols];
      TTY.default_tty_ops.ioctl_tiocgwinsz = winsize;
      TTY.default_tty1_ops.ioctl_tiocgwinsz = winsize;

      // Vim only has builtin termcap entries, the terminal must be compatible
      // with xterm.
      ENV['TERM'] = 'xterm-256color';

      Module['vimInput'] = VimHost.input;
      Module['vimResize'] = VimHost.resize;
    },

    output(bytes) {
      if (Module['vimOutput']) {
        Module['vimOutput'](bytes);
      } else {
        out(new TextDecoder().decode(bytes));
      }
    },

    input(data) {
      if (typeof data == 'string') {
        data = new TextEncoder().encode(data);
      }
      if (data.length) {
        VimHost.chunks.push(data);
        if (!VimHost.sleeping || data.includes(3 /* CTRL-C */)) {
          VimHost.wake?.(1 /* WASM_WAIT_INPUT */);
        }
      }
    },

    resize(cols, rows) {
      if (cols < 1 || rows < 1 || (cols == VimHost.cols && rows == VimHost.rows)) {
        return;
      }
      VimHost.cols = cols;
      VimHost.rows = rows;
      // Does nothing before Vim has installed the signal handler.
      _raise(28 /* SIGWINCH */);
      if (!VimHost.sleeping) {
        VimHost.wake?.(2 /* WASM_WAIT_INTERRUPT */);
      }
    },

    // Move up to "length" bytes of input to "buffer".
    read(buffer, offset, length) {
      var done = 0;
      while (done < length && VimHost.chunks.length) {
        var chunk = VimHost.chunks[0];
        var n = Math.min(length - done, chunk.length - VimHost.offset);
        buffer.set(chunk.subarray(VimHost.offset, VimHost.offset + n), offset + done);
        done += n;
        VimHost.offset += n;
        if (VimHost.offset >= chunk.length) {
          VimHost.chunks.shift();
          VimHost.offset = 0;
        }
      }
      return done;
    },

    // Call "func" after pending events were handled.  Unlike setTimeout()
    // this does not have a minimum delay.
    schedule(func) {
      if (typeof setImmediate == 'function') {
        setImmediate(func);
        return;
      }
      if (!VimHost.channel) {
        VimHost.channel = new MessageChannel();
        VimHost.channel.port1.onmessage = () => {
          var f = VimHost.scheduled;
          VimHost.scheduled = null;
          f?.();
        };
      }
      VimHost.scheduled = func;
      VimHost.channel.port2.postMessage(0);
    },
  },

  // Return non-zero when there is input that Vim can read.
  vim_wasm_pending__deps: ['$VimHost'],
  vim_wasm_pending: () => VimHost.chunks.length,

  // Wait for input for up to "msec" msec, forever when "msec" is negative.
  // When "ignoreInput" is non-zero sleep for "msec" msec, only a typed CTRL-C
  // ends it early.
  // Suspends Vim until the returned Promise is resolved.
  vim_wasm_wait__deps: ['$VimHost'],
  vim_wasm_wait__async: 'auto',
  vim_wasm_wait: (msec, ignoreInput) => new Promise((resolve) => {
    var timer = msec < 0 ? 0 : setTimeout(() => {
      VimHost.wake = null;
      resolve(0 /* WASM_WAIT_TIMEOUT */);
    }, msec);
    VimHost.sleeping = !!ignoreInput;
    VimHost.wake = (result) => {
      VimHost.wake = null;
      clearTimeout(timer);
      resolve(result);
    };
  }),

  // Let the event loop handle pending events, such as a typed CTRL-C.
  vim_wasm_yield__deps: ['$VimHost'],
  vim_wasm_yield__async: 'auto',
  vim_wasm_yield: () => new Promise((resolve) => VimHost.schedule(resolve)),
});
