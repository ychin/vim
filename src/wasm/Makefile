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

# Features that do not apply to a web page are disabled.
CONF_ARGS = --with-features=huge \
	--prefix=/usr \
	--disable-gui --without-x --without-wayland \
	--disable-channel --disable-terminal --disable-netbeans \
	--disable-gpm --disable-sysmouse \
	--disable-acl --disable-xattr --disable-selinux --disable-smack \
	--disable-libsodium --disable-canberra --disable-xsmp \
	--with-compiledby="$(COMPILEDBY)"
COMPILEDBY = Emscripten

# Emscripten has no working getrlimit().  Without msgfmt configure would
# silently disable translated messages.
CONF_ENV = ac_cv_func_getrlimit=no MSGFMT="$(MSGFMT)"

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

# Languages of the translated messages to include, from src/po.  All of them
# add about 7 Mbyte to vim.data.  To include fewer, or none when empty:
#	make LANGUAGES="de fr"
LANGUAGES = af ca cs da de en_GB eo es fi fr ga hu hy it ja ko lv nb nl no \
	pl pt_BR ru sk sr sv ta tr uk vi zh_CN zh_TW
# GNU gettext tools.  The message files must be converted to UTF-8, the C
# library does not convert.
MSGFMT	= msgfmt
MSGCONV	= msgconv
LANG_LIST = $(BUILD)/wasm-lang.list
LANG_STAMP = $(BUILD)/wasm-lang.stamp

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
	@for p in $(MSGFMT) $(MSGCONV); do \
		command -v $$p >/dev/null || { \
			echo "$$p not found, install GNU gettext"; exit 1; }; \
	done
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

# Remember $(LANGUAGES), the file only changes when its value changed.
$(LANG_LIST): FORCE
	@echo "$(LANGUAGES)" > $@.new
	@if cmp -s $@.new $@; then rm $@.new; else mv $@.new $@; fi

# Compile the message files into $(RUNTIME_STAGE)/lang.  The locale name
# without ".UTF-8" is used for the directory, that is what the C library looks
# for.  Use XX.UTF-8.po when it exists.
$(LANG_STAMP): $(RUNTIME_STAMP) $(LANG_LIST) \
		$(wildcard $(LANGUAGES:%=$(SRCDIR)/po/%.po)) \
		$(wildcard $(LANGUAGES:%=$(SRCDIR)/po/%.UTF-8.po))
	rm -rf $@ $(RUNTIME_STAGE)/lang
	for l in $(LANGUAGES); do \
		po=$(SRCDIR)/po/$$l.UTF-8.po; \
		test -f $$po || po=$(SRCDIR)/po/$$l.po; \
		mkdir -p $(RUNTIME_STAGE)/lang/$$l/LC_MESSAGES && \
		$(MSGCONV) -t UTF-8 -o $(BUILD)/wasm-lang.po $$po && \
		OLD_PO_FILE_INPUT=yes $(MSGFMT) \
			-o $(RUNTIME_STAGE)/lang/$$l/LC_MESSAGES/vim.mo \
			$(BUILD)/wasm-lang.po || exit 1; \
	done
	rm -f $(BUILD)/wasm-lang.po
	touch $@

# The Makefile of Vim does not know about what else goes into the link
# command, force linking when one of these changed.
vim: config $(RUNTIME_STAMP) $(LANG_STAMP)
	for f in vim_library.js Makefile $(RUNTIME_STAMP) $(LANG_STAMP); do \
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

.PHONY: all config runtime vim dist serve clean FORCE
