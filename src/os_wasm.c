/* vi:set ts=8 sts=4 sw=4 noet:
 *
 * VIM - Vi IMproved	by Bram Moolenaar
 *
 * Do ":help uganda"  in Vim to read copying and usage conditions.
 * Do ":help credits" in Vim to see a list of people who contributed.
 * See README.txt for an overview of the Vim source code.
 */

/*
 * os_wasm.c: Code specific for WebAssembly, built with Emscripten.
 *
 * Vim runs as a terminal program, using the Unix code in os_unix.c.  The
 * terminal is provided by JavaScript (e.g. xterm.js), see wasm/README.md.
 * Only the parts that cannot work like on Unix are here:
 * - Waiting for input and sleeping must not block the JavaScript event loop.
 *   The WebAssembly stack is suspended instead, using JSPI (JavaScript
 *   Promise Integration).
 * - There are no asynchronous signals: timeouts and CTRL-C are polled.
 * - No other processes can be started: no shell commands, jobs or terminal.
 * - There is no terminal library: the few termcap functions are here.
 *
 * The JavaScript side is in wasm/vim_library.js.
 */

#include "vim.h"

#include <emscripten.h>

// Implemented in wasm/vim_library.js.
int vim_wasm_pending(void);
int vim_wasm_wait(int msec, int ignore_input);
void vim_wasm_yield(void);

// Values returned by vim_wasm_wait().
#define WASM_WAIT_TIMEOUT	0
#define WASM_WAIT_INPUT		1
#define WASM_WAIT_INTERRUPT	2

/*
 * While Vim is busy the JavaScript event loop does not run, thus typed keys
 * (including CTRL-C) and resize events are not delivered.  Therefore yield to
 * the event loop now and then when checking for input.  This is the minimum
 * time in msec between two yields.  Lower values make Vim slower, higher
 * values make the page less responsive when Vim runs in the main thread.
 */
#define WASM_YIELD_INTERVAL	10.0

static double last_yield = 0.0;

#ifdef FEAT_RELTIME
static volatile sig_atomic_t	timeout_flag = FALSE;
static int			timeout_active = FALSE;
static double			timeout_deadline;
#endif

/*
 * Wait "msec" msec until a character is available from the terminal.
 * "msec" == 0 will check for characters once.
 * "msec" == -1 will block until a character is available.
 * "interrupted" (if not NULL) is set to TRUE when no character is available
 * but something else needs to be done.
 * This replaces RealWaitForChar() in os_unix.c.  With "msec" zero it is also
 * what mch_breakcheck() uses to check for CTRL-C.
 */
    int
RealWaitForChar(
	int	fd UNUSED,
	long	msec,
	int	*check_for_gpm UNUSED,
	int	*interrupted)
{
    int	    res;

    if (msec == 0)
    {
	double now = emscripten_get_now();

#ifdef FEAT_RELTIME
	if (timeout_active && now >= timeout_deadline)
	    timeout_flag = TRUE;
#endif
	if (now - last_yield >= WASM_YIELD_INTERVAL)
	{
	    vim_wasm_yield();
	    last_yield = emscripten_get_now();
	}
	return vim_wasm_pending();
    }

    if (vim_wasm_pending())
	return TRUE;

    res = vim_wasm_wait(msec < 0 ? -1 : msec > INT_MAX ? INT_MAX : (int)msec,
									FALSE);
    last_yield = emscripten_get_now();
    if (res == WASM_WAIT_INTERRUPT && interrupted != NULL)
	*interrupted = TRUE;
    return res == WASM_WAIT_INPUT;
}

/*
 * Sleep for "msec" msec without looking at typed characters, for mch_delay().
 * On Unix a CTRL-C would cause a SIGINT that interrupts the sleep.  Here the
 * sleep ends early when CTRL-C is typed, it will then be found in the input.
 */
    void
mch_wasm_delay(long msec)
{
    if (msec > 0)
	(void)vim_wasm_wait(msec > INT_MAX ? INT_MAX : (int)msec, TRUE);
    last_yield = emscripten_get_now();
}

#if defined(HAVE_LOCALE_H) || defined(X_LOCALE)
/*
 * Return the names of the available locales in allocated memory, separated by
 * a NL, for completion of ":language".  The "locale -a" command cannot be
 * run and the C library accepts any name, thus use the languages for which
 * translated messages are available, which is what matters.
 * Returns NULL when out of memory.
 */
    char_u *
mch_wasm_locales(void)
{
    garray_T	    ga;
    int		    mustfree = FALSE;
    char_u	    *rtp = vim_getenv((char_u *)"VIMRUNTIME", &mustfree);
    DIR		    *dirp = NULL;
    struct dirent   *dp;

    ga_init2(&ga, 1, 200);
    if (rtp != NULL)
    {
	vim_snprintf((char *)NameBuff, MAXPATHL, "%s/lang", rtp);
	dirp = opendir((char *)NameBuff);
	if (mustfree)
	    vim_free(rtp);
    }
    if (dirp != NULL)
    {
	while ((dp = readdir(dirp)) != NULL)
	    if (dp->d_name[0] != '.')
	    {
		ga_concat(&ga, (char_u *)dp->d_name);
		ga_append(&ga, NL);
	    }
	closedir(dirp);
    }
    ga_concat(&ga, (char_u *)"C");
    ga_append(&ga, NUL);
    return (char_u *)ga.ga_data;
}
#endif

#if defined(FEAT_RELTIME)
/*
 * Stop any active timeout.
 */
    void
stop_timeout(void)
{
    timeout_active = FALSE;
    timeout_flag = FALSE;
}

/*
 * Start the timeout timer.
 *
 * The return value is a pointer to a flag that is initialised to FALSE.  If
 * the timeout expires, the flag is set to TRUE.
 *
 * There are no signals or threads that can set the flag asynchronously,
 * instead the time is checked in RealWaitForChar(), which is called
 * regularly through ui_breakcheck().
 */
    volatile sig_atomic_t *
start_timeout(long msec)
{
    timeout_flag = FALSE;
    timeout_deadline = emscripten_get_now() + (double)msec;
    timeout_active = TRUE;
    return &timeout_flag;
}
#endif

/*
 * Minimal replacements for the termcap library functions.  There is no
 * termcap or terminfo database.  The terminal must be compatible with xterm,
 * the builtin xterm termcap is used.  Like on a Unix system, tgetent() and
 * friends only add what is missing there, mainly the color support.  The
 * entries are in termcap (not terminfo) format, thus only "%d", "%i", "%+"
 * and "%%" need to be supported in tgoto().
 */
static struct {
    char    *id;
    char    *value;
} wasm_termcap[] = {
    {"AF", "\033[3%dm"},	    // set foreground color
    {"AB", "\033[4%dm"},	    // set background color
    {"op", "\033[39;49m"},	    // reset colors
    {"ZH", "\033[3m"},	    // italic on
    {"ZR", "\033[23m"},	    // italic off
    {"Cs", "\033[4:3m"},	    // undercurl on
    {"Ce", "\033[4:0m"},	    // undercurl off
    {NULL, NULL}
};

    int
tgetent(char *bp UNUSED, char *name UNUSED)
{
    return 1;
}

    int
tgetnum(char *id)
{
    if (STRCMP(id, "Co") == 0)
	return 256;
    if (STRCMP(id, "co") == 0)
	return 80;
    if (STRCMP(id, "li") == 0)
	return 24;
    return -1;
}

    int
tgetflag(char *id UNUSED)
{
    return 0;
}

    char *
tgetstr(char *id, char **area)
{
    int	    i;
    char    *p;

    for (i = 0; wasm_termcap[i].id != NULL; ++i)
	if (STRCMP(id, wasm_termcap[i].id) == 0)
	{
	    if (area == NULL || *area == NULL)
		return wasm_termcap[i].value;
	    p = *area;
	    STRCPY(p, wasm_termcap[i].value);
	    *area += STRLEN(p) + 1;
	    return p;
	}
    return NULL;
}

/*
 * Skip over the part of a terminfo conditional that is not used.  "p" points
 * just after "%t" or "%e".  Stops at the matching "%;" and when "at_else" is
 * TRUE also at the matching "%e".  Returns a pointer to the character after
 * that, or to the terminating NUL.
 */
    static char *
skip_conditional(char *p, int at_else)
{
    int	    level = 0;

    while (*p != NUL)
    {
	if (*p++ != '%' || *p == NUL)
	    continue;
	if (*p == '?')
	    ++level;
	else if (*p == ';')
	{
	    if (level-- == 0)
		return p + 1;
	}
	else if (*p == 'e' && level == 0 && at_else)
	    return p + 1;
	++p;
    }
    return p;
}

/*
 * Fill in the parameters in termcap entry "cm".
 * Handles the termcap style: "%d", "%+c", "%i" and "%%", where the first
 * parameter used is "y" and the second one "x".
 * A few builtin termcap entries use the terminfo style, also when TERMINFO
 * is not defined.  What is used there is handled as well: "%p1", "%{nr}",
 * "%=" and "%? %t %e %;".
 */
    char *
tgoto(char *cm, int x, int y)
{
    static char	buf[80];
    char	*s = buf;
    char	*e = buf + sizeof(buf) - 12;
    int		params[2];
    int		next = 0;	// index in params[] for termcap style
    int		stack[4];
    int		sp = 0;
    int		n;

    if (cm == NULL)
	return "OOPS";
    params[0] = y;
    params[1] = x;
    while (*cm != NUL && s < e)
    {
	if (*cm != '%')
	{
	    *s++ = *cm++;
	    continue;
	}
	++cm;
	switch (*cm++)
	{
	    case '%':
		*s++ = '%';
		break;
	    case 'i':
		++params[0];
		++params[1];
		break;
	    case 'd':
		n = sp > 0 ? stack[--sp] : params[next++ & 1];
		s += sprintf(s, "%d", n);
		break;
	    case '+':
		if (*cm == NUL)
		    return "OOPS";
		*s++ = (char)(*cm++ + params[next++ & 1]);
		break;
	    case 'p':
		if ((*cm != '1' && *cm != '2') || sp == 4)
		    return "OOPS";
		stack[sp++] = params[*cm++ - '1'];
		break;
	    case '{':
		n = 0;
		while (VIM_ISDIGIT(*cm))
		    n = n * 10 + (*cm++ - '0');
		if (*cm++ != '}' || sp == 4)
		    return "OOPS";
		stack[sp++] = n;
		break;
	    case '=':
		if (sp < 2)
		    return "OOPS";
		--sp;
		stack[sp - 1] = stack[sp - 1] == stack[sp];
		break;
	    case '?':
	    case ';':
		break;
	    case 't':
		if (sp == 0)
		    return "OOPS";
		if (!stack[--sp])
		    cm = skip_conditional(cm, TRUE);
		break;
	    case 'e':
		cm = skip_conditional(cm, FALSE);
		break;
	    default:
		return "OOPS";
	}
    }
    *s = NUL;
    return buf;
}

    int
tputs(char *s, int affcnt UNUSED, int (*outc)(int))
{
    if (s != NULL)
	while (*s != NUL)
	    (void)outc(*s++);
    return 0;
}
