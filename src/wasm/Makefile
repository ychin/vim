# Makefile for building Vim for WebAssembly with Emscripten, to run Vim in a
# web page.  See README.md in this directory.
#
# Requires the Emscripten SDK to be activated ("source emsdk_env.sh").
#
#	make		build Vim and put the files for the web in $(DIST)
#	make serve	serve $(DIST) on http://localhost:8000
#	make clean	delete the build directory and $(DIST)
#
# Vim is built in a shadow directory, thus this does not interfere with a
# native build in the "src" directory.

SRCDIR	= ..
# Name of the directory under $(SRCDIR) where Vim is built.
SHADOW	= shadow-wasm
BUILD	= $(SRCDIR)/$(SHADOW)
# Where the files to be put on a web server end up.
DIST	= dist

EMCONFIGURE = emconfigure
EMMAKE	= emmake

# Optimization: use "-Os" for a smaller download, "-O0 -g" for debugging.
OPT	= -O2

# setjmp() must not go through JavaScript, that does not work with JSPI.
CFLAGS	= $(OPT) -sSUPPORT_LONGJMP=wasm

# Features that do not apply to a web page are disabled.  Things that can be
# made to work later, such as translated messages (--enable-nls), are
# disabled until the needed libraries are available.
CONF_ARGS = --with-features=huge \
	--prefix=/usr \
	--disable-gui --without-x --without-wayland \
	--disable-channel --disable-terminal --disable-netbeans \
	--disable-gpm --disable-sysmouse \
	--disable-nls \
	--disable-acl --disable-xattr --disable-selinux --disable-smack \
	--disable-libsodium --disable-canberra --disable-xsmp \
	--with-compiledby="$(COMPILEDBY)"
COMPILEDBY = Emscripten

# Emscripten has no working getrlimit().
CONF_ENV = ac_cv_func_getrlimit=no

# Where Emscripten can run: add ",node" to be able to test with Node.js.
ENVIRONMENT = web,worker

# The runtime files are loaded into the in-memory file system at startup.
# These are left out, relative to the runtime directory.  Add more here to
# make the download smaller.
RUNTIME_EXCLUDE = syntax/testdir indent/testdir \
	spell/en.ascii.* spell/en.latin1.* spell/README* spell/*/ \
	lang print bitmaps icons tools macros/maze macros/urm \
	doc/*.1 doc/*.man doc/*.info doc/*.pl doc/*.awk doc/*.c doc/Make* \
	vimlogo.* vim16x16.* vim32x32.* vim48x48.* *.desktop* \
	Makefile */Makefile */Make_*.mak
RUNTIME_STAGE = $(BUILD)/wasm-runtime
RUNTIME_STAMP = $(BUILD)/wasm-runtime.stamp

# JSPI is used to suspend Vim while waiting for a key or sleeping.
LINK_FLAGS = $(CFLAGS) \
	-sJSPI \
	--js-library $(CURDIR)/vim_library.js \
	-sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createVim \
	-sENVIRONMENT=$(ENVIRONMENT) \
	-sINVOKE_RUN=0 -sEXIT_RUNTIME \
	-sALLOW_MEMORY_GROWTH -sSTACK_SIZE=2MB \
	-sEXPORTED_RUNTIME_METHODS=FS,ENV,IDBFS,callMain \
	-lidbfs.js \
	--preload-file wasm-runtime@/usr/share/vim/runtime

DIST_FILES = vimwasm.js vimwasm_worker.js index.html

all: dist

# Create the shadow directory and run configure.
$(BUILD)/auto/config.h:
	test -d $(BUILD) || $(MAKE) -C $(SRCDIR) shadow SHADOWDIR=$(SHADOW)
	cd $(BUILD) && $(CONF_ENV) CFLAGS="$(CFLAGS)" \
		$(EMCONFIGURE) ./configure $(CONF_ARGS)

config: $(BUILD)/auto/config.h

# Copy the runtime files that are to be included.  This is done only once,
# use "make runtime" after changing runtime files.
$(RUNTIME_STAMP):
	rm -rf $(RUNTIME_STAGE)
	cp -R $(SRCDIR)/../runtime $(RUNTIME_STAGE)
	cd $(RUNTIME_STAGE) && rm -rf $(RUNTIME_EXCLUDE)
	touch $@

runtime:
	rm -f $(RUNTIME_STAMP)
	$(MAKE) $(RUNTIME_STAMP)

# The Makefile of Vim does not know about what else goes into the link
# command, force linking when one of these changed.
vim: config $(RUNTIME_STAMP)
	for f in vim_library.js Makefile $(RUNTIME_STAMP); do \
		if test $$f -nt $(BUILD)/vim.js; then rm -f $(BUILD)/vim.js; fi; \
	done
	cd $(BUILD) && $(EMMAKE) $(MAKE) EXEEXT=.js LDFLAGS="$(LINK_FLAGS)" vim.js

dist: vim
	mkdir -p $(DIST)
	cp $(BUILD)/vim.js $(BUILD)/vim.wasm $(BUILD)/vim.data $(DIST)
	cp $(DIST_FILES) $(DIST)

serve:
	cd $(DIST) && python3 -m http.server 8000

clean:
	rm -rf $(BUILD) $(DIST)

.PHONY: all config runtime vim dist serve clean
