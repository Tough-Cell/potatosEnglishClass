#define _DEFAULT_SOURCE 1
#include <stdio.h>
#include <stdarg.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <limits.h>
#include <unistd.h>
#include <dirent.h>
#include <errno.h>
#include <pthread.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <netinet/in.h>
#include <arpa/inet.h>

typedef struct { char *p; size_t n, cap; } Buf;
static void binit(Buf *b) { b->p = NULL; b->n = 0; b->cap = 0; }
static void bfree(Buf *b) { free(b->p); binit(b); }
static void reserve(Buf *b, size_t extra) {
    if (b->n + extra + 1 <= b->cap) return;
    size_t c = b->cap ? b->cap : 64;
    while (c < b->n + extra + 1) c *= 2;
    b->p = (char *)realloc(b->p, c);
    if (!b->p) { fprintf(stderr, "out of memory\n"); exit(3); }
    b->cap = c;
}
static void bput(Buf *b, const void *d, size_t n) { reserve(b, n); memcpy(b->p + b->n, d, n); b->n += n; b->p[b->n] = 0; }
static void bputs(Buf *b, const char *s) { if (s) bput(b, s, strlen(s)); }
static void bputc(Buf *b, char c) { bput(b, &c, 1); }
static char *btake(Buf *b) { reserve(b, 0); char *p = b->p; binit(b); return p; }
static char *xstrdup(const char *s) { char *p = (char *)malloc(strlen(s) + 1); strcpy(p, s); return p; }
static char *xstrndup(const char *s, size_t n) { char *p = (char *)malloc(n + 1); memcpy(p, s, n); p[n] = 0; return p; }

static void bfmt(Buf *b, const char *fmt, ...) {
    char tmp[512]; va_list ap;
    va_start(ap, fmt); vsnprintf(tmp, sizeof(tmp), fmt, ap); va_end(ap);
    bputs(b, tmp);
}

enum { J_NULL = 0, J_BOOL, J_NUM, J_STR, J_ARR, J_OBJ };
typedef struct JV {
    int t; int b; double num; char *s;
    struct JV **items; char **keys; size_t n, cap;
} JV;
static JV *jnew(int t) { JV *v = (JV *)calloc(1, sizeof(JV)); v->t = t; return v; }
static JV *jnull(void) { return jnew(J_NULL); }
static JV *jbool(int b) { JV *v = jnew(J_BOOL); v->b = b; return v; }
static JV *jnum(double d) { JV *v = jnew(J_NUM); v->num = d; return v; }
static JV *jstr(const char *s) { JV *v = jnew(J_STR); v->s = xstrdup(s ? s : ""); return v; }
static void jfree(JV *v) {
    if (!v) return;
    for (size_t i = 0; i < v->n; i++) { jfree(v->items[i]); free(v->keys ? v->keys[i] : NULL); }
    free(v->items); free(v->keys); free(v->s); free(v);
}
static void jgrow(JV *v) {
    if (v->n + 1 <= v->cap) return;
    size_t c = v->cap ? v->cap * 2 : 8;
    v->items = (JV **)realloc(v->items, c * sizeof(JV *));
    v->keys = (char **)realloc(v->keys, c * sizeof(char *));
    if (!v->items || !v->keys) { fprintf(stderr, "out of memory\n"); exit(3); }
    v->cap = c;
}
static void jpush(JV *a, JV *v) { jgrow(a); a->items[a->n] = v; a->keys[a->n] = NULL; a->n++; }
static void jset(JV *o, const char *k, JV *v) {
    for (size_t i = 0; i < o->n; i++) if (strcmp(o->keys[i], k) == 0) { jfree(o->items[i]); o->items[i] = v; return; }
    jgrow(o); o->keys[o->n] = xstrdup(k); o->items[o->n] = v; o->n++;
}
static JV *jget(JV *o, const char *k) {
    if (!o || o->t != J_OBJ) return NULL;
    for (size_t i = 0; i < o->n; i++) if (strcmp(o->keys[i], k) == 0) return o->items[i];
    return NULL;
}
static const char *jgets(JV *o, const char *k) { JV *v = jget(o, k); return (v && v->t == J_STR) ? v->s : ""; }
static void jesc(Buf *o, const char *s) {
    bputc(o, '"');
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        switch (*p) {
        case '"': bputs(o, "\\\""); break; case '\\': bputs(o, "\\\\"); break;
        case '\b': bputs(o, "\\b"); break; case '\f': bputs(o, "\\f"); break;
        case '\n': bputs(o, "\\n"); break; case '\r': bputs(o, "\\r"); break;
        case '\t': bputs(o, "\\t"); break;
        default: if (*p < 0x20) bfmt(o, "\\u%04x", (unsigned)*p); else bputc(o, (char)*p);
        }
    }
    bputc(o, '"');
}
static void jdump(JV *v, Buf *o) {
    if (!v) { bputs(o, "null"); return; }
    switch (v->t) {
    case J_NULL: bputs(o, "null"); break;
    case J_BOOL: bputs(o, v->b ? "true" : "false"); break;
    case J_NUM: bfmt(o, "%.17g", v->num); break;
    case J_STR: jesc(o, v->s); break;
    case J_ARR:
        bputc(o, '[');
        for (size_t i = 0; i < v->n; i++) { if (i) bputc(o, ','); jdump(v->items[i], o); }
        bputc(o, ']'); break;
    case J_OBJ:
        bputc(o, '{');
        for (size_t i = 0; i < v->n; i++) { if (i) bputc(o, ','); jesc(o, v->keys[i]); bputc(o, ':'); jdump(v->items[i], o); }
        bputc(o, '}'); break;
    }
}
static char *jdumps(JV *v) { Buf b; binit(&b); jdump(v, &b); return btake(&b); }
static void jws(const char **p) { while (**p == ' ' || **p == '\t' || **p == '\r' || **p == '\n') (*p)++; }
static void utf8append(Buf *b, unsigned cp) {
    if (cp < 0x80) bputc(b, (char)cp);
    else if (cp < 0x800) { bputc(b, (char)(0xc0 | (cp >> 6))); bputc(b, (char)(0x80 | (cp & 63))); }
    else if (cp < 0x10000) { bputc(b, (char)(0xe0 | (cp >> 12))); bputc(b, (char)(0x80 | ((cp >> 6) & 63))); bputc(b, (char)(0x80 | (cp & 63))); }
    else { bputc(b, (char)(0xf0 | (cp >> 18))); bputc(b, (char)(0x80 | ((cp >> 12) & 63))); bputc(b, (char)(0x80 | ((cp >> 6) & 63))); bputc(b, (char)(0x80 | (cp & 63))); }
}
static int jhex4(const char *p, unsigned *out) {
    unsigned v = 0;
    for (int i = 0; i < 4; i++) { char c = p[i]; int d;
        if (c >= '0' && c <= '9') d = c - '0'; else if (c >= 'a' && c <= 'f') d = c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') d = c - 'A' + 10; else return 0;
        v = (v << 4) | (unsigned)d; }
    *out = v; return 1;
}
static JV *jparse(const char **pp);
static JV *jpstr(const char **pp) {
    const char *p = *pp; Buf b; binit(&b);
    if (*p != '"') { bfree(&b); return jnull(); }
    p++;
    while (*p && *p != '"') {
        if (*p == '\\') {
            p++;
            switch (*p) {
            case 'n': bputc(&b, '\n'); p++; break; case 'r': bputc(&b, '\r'); p++; break;
            case 't': bputc(&b, '\t'); p++; break; case 'b': bputc(&b, '\b'); p++; break;
            case 'f': bputc(&b, '\f'); p++; break; case '"': bputc(&b, '"'); p++; break;
            case '\\': bputc(&b, '\\'); p++; break; case '/': bputc(&b, '/'); p++; break;
            case 'u': {
                unsigned cp = 0;
                if (!jhex4(p + 1, &cp)) { bfree(&b); return jnull(); }
                p += 5;
                if (cp >= 0xd800 && cp <= 0xdbff && p[0] == '\\' && p[1] == 'u') {
                    unsigned lo = 0;
                    if (jhex4(p + 2, &lo) && lo >= 0xdc00 && lo <= 0xdfff) {
                        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00); p += 6;
                    }
                }
                utf8append(&b, cp); break;
            }
            default: bputc(&b, *p); p++; break;
            }
        } else { bputc(&b, *p); p++; }
    }
    if (*p == '"') p++;
    *pp = p; JV *v = jstr(""); free(v->s); v->s = btake(&b); return v;
}
static JV *jparse(const char **pp) {
    const char *p = *pp; jws(&p); *pp = p;
    if (!*p) return jnull();
    if (*p == '"') return jpstr(pp);
    if (*p == '{') {
        JV *o = jnew(J_OBJ); p++; jws(&p);
        if (*p == '}') { *pp = p + 1; return o; }
        for (;;) {
            jws(&p); if (*p != '"') break;
            JV *k = jpstr(&p); jws(&p);
            if (*p != ':') { jfree(k); break; }
            p++; JV *v = jparse(&p);
            char *ks = xstrdup(k->s); jfree(k);
            jset(o, ks, v); free(ks);
            jws(&p); if (*p == ',') { p++; continue; } if (*p == '}') p++; break;
        }
        *pp = p; return o;
    }
    if (*p == '[') {
        JV *a = jnew(J_ARR); p++; jws(&p);
        if (*p == ']') { *pp = p + 1; return a; }
        for (;;) {
            JV *v = jparse(&p); jpush(a, v);
            jws(&p); if (*p == ',') { p++; continue; } if (*p == ']') p++; break;
        }
        *pp = p; return a;
    }
    if (strncmp(p, "true", 4) == 0) { *pp = p + 4; return jbool(1); }
    if (strncmp(p, "false", 5) == 0) { *pp = p + 5; return jbool(0); }
    if (strncmp(p, "null", 4) == 0) { *pp = p + 4; return jnull(); }
    if (*p == '-' || (*p >= '0' && *p <= '9')) {
        char *e; double d = strtod(p, &e);
        if (e == p) { *pp = p + 1; return jnull(); }
        *pp = e; return jnum(d);
    }
    *pp = p + 1; return jnull();
}
static JV *jparseStr(const char *s) { const char *p = s; return jparse(&p); }

static char *g_root = NULL;
static char *g_self = NULL;
static char *g_savesZip = NULL;

static pthread_mutex_t g_logMtx = PTHREAD_MUTEX_INITIALIZER;
static volatile int g_running = 0;
static volatile int g_srvBusy = 0;
static volatile int g_serverFailed = 0;
static int g_listen = -1;
static uint32_t CRC_TAB[256];
static void initCrc(void) {
    for (unsigned i = 0; i < 256; i++) { uint32_t c = i;
        for (int k = 0; k < 8; k++) c = (c >> 1) ^ (c & 1 ? 0xEDB88320u : 0);
        CRC_TAB[i] = c; }
}
static uint32_t crc32s(const char *s, size_t n) {
    uint32_t c = 0xffffffffu;
    for (size_t i = 0; i < n; i++) c = CRC_TAB[(c ^ (unsigned char)s[i]) & 255] ^ (c >> 8);
    return c ^ 0xffffffffu;
}
static void put16(Buf *o, unsigned v) { bputc(o, (char)(v & 255)); bputc(o, (char)((v >> 8) & 255)); }
static void put32(Buf *o, uint32_t v) { bputc(o, (char)(v & 255)); bputc(o, (char)((v >> 8) & 255)); bputc(o, (char)((v >> 16) & 255)); bputc(o, (char)((v >> 24) & 255)); }
static unsigned rd16(const char *p) { return (unsigned)((unsigned char)p[0] | ((unsigned char)p[1] << 8)); }
static uint32_t rd32(const char *p) { return (uint32_t)((unsigned char)p[0] | ((unsigned char)p[1] << 8) | ((unsigned char)p[2] << 16) | ((uint32_t)(unsigned char)p[3] << 24)); }
static uint64_t rd64(const char *p) { return (uint64_t)rd32(p) | ((uint64_t)rd32(p + 4) << 32); }

static char *rootDir(const char *argv0) {

    char cwd[4096];
    if (!getcwd(cwd, sizeof(cwd))) strcpy(cwd, ".");
    char abs[8192];
    if (argv0 && *argv0) {
        if (argv0[0] == '/') snprintf(abs, sizeof(abs), "%s", argv0);
        else snprintf(abs, sizeof(abs), "%s/%s", cwd, argv0);
    } else snprintf(abs, sizeof(abs), "%s/舟土豆的英语课.com", cwd);
    g_self = xstrdup(abs);
    char *slash = strrchr(abs, '/');
    return slash ? xstrndup(abs, (size_t)(slash - abs)) : xstrdup(".");
}
static char *ipClean(const char *ip) {
    Buf b; binit(&b);
    for (const char *p = ip; *p; p++) {
        unsigned char c = (unsigned char)*p;
        bputc(&b, (isalnum(c) || c == '_' || c == '.' || c == ':' || c == '-') ? (char)c : '_');
    }
    if (!b.n) bputs(&b, "unknown");
    return btake(&b);
}
static int hexval(char c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) - 'a' + 10; }
static char *urlDecodeRange(const char *s, size_t n) {
    Buf b; binit(&b);
    for (size_t i = 0; i < n; i++) {
        if (s[i] == '%' && i + 2 < n) { bputc(&b, (char)((hexval(s[i + 1]) << 4) | hexval(s[i + 2]))); i += 2; }
        else if (s[i] == '+') bputc(&b, ' ');
        else bputc(&b, s[i]);
    }
    return btake(&b);
}
static char *urlDecode(const char *s) { return urlDecodeRange(s, strlen(s)); }
static char *qget(const char *q, const char *key) {
    const char *p = q;
    while (*p) {
        const char *e = strchr(p, '&'); size_t len = e ? (size_t)(e - p) : strlen(p);
        const char *eq = memchr(p, '=', len);
        size_t kl = eq ? (size_t)(eq - p) : len;
        if (kl == strlen(key) && strncmp(p, key, kl) == 0)
            return eq ? urlDecodeRange(eq + 1, len - kl - 1) : xstrdup("");
        if (!e) break;
        p = e + 1;
    }
    return xstrdup("");
}

static int utf8NameOk(const char *s, int dot) {
    const unsigned char *p = (const unsigned char *)s;
    while (*p) {
        unsigned char c = *p;
        if (c < 0x80) {
            if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '-' || (dot && c == '.')) { p++; continue; }
            return 0;
        }
        if ((c & 0xf0) == 0xe0 && p[1] && p[2] && (p[1] & 0xc0) == 0x80 && (p[2] & 0xc0) == 0x80) {
            unsigned cp = ((c & 0x0f) << 12) | ((p[1] & 0x3f) << 6) | (p[2] & 0x3f);
            if (cp >= 0x4e00 && cp <= 0x9fff) { p += 3; continue; }
            return 0;
        }
        return 0;
    }
    return 1;
}
static int safeSlot(const char *s) { return s && *s && strlen(s) <= 40 && utf8NameOk(s, 0); }
static int safeSdName(const char *s) {
    if (!s || !*s || strlen(s) > 80 || strstr(s, "..") || !utf8NameOk(s, 1)) return 0;
    const char *p = strrchr(s, '.'); if (!p) return 0;
    char ext[16]; size_t n = strlen(p); if (n >= sizeof(ext)) return 0;
    for (size_t i = 0; i < n; i++) ext[i] = (char)tolower((unsigned char)p[i]);
    ext[n] = 0;
    return strcmp(ext, ".txt") == 0 || strcmp(ext, ".html") == 0 || strcmp(ext, ".htm") == 0;
}
static const unsigned long long SD_CAP = 64ULL * 1024 * 1024 * 1024;

typedef struct { char *name; uint64_t lh, data, size; uint32_t crc; } ZEnt;
typedef struct { ZEnt *es; size_t n, cap; uint64_t cdOff; int ok; char *path; } ZScan;
typedef struct { char *name; uint64_t size; } ZFile;
typedef struct { ZFile *f; size_t n, cap; } ZList;
static void zfree(ZScan *z) { for (size_t i = 0; i < z->n; i++) free(z->es[i].name); free(z->es); free(z->path); memset(z, 0, sizeof(*z)); }
static void zpush(ZScan *z, ZEnt e) {
    if (z->n + 1 > z->cap) { size_t c = z->cap ? z->cap * 2 : 32; z->es = (ZEnt *)realloc(z->es, c * sizeof(ZEnt)); if (!z->es) exit(3); z->cap = c; }
    z->es[z->n++] = e;
}
static void zlpush(ZList *l, const char *name, uint64_t size) {
    if (l->n + 1 > l->cap) { size_t c = l->cap ? l->cap * 2 : 32; l->f = (ZFile *)realloc(l->f, c * sizeof(ZFile)); if (!l->f) exit(3); l->cap = c; }
    l->f[l->n].name = xstrdup(name); l->f[l->n].size = size; l->n++;
}
static void zlfree(ZList *l) { for (size_t i = 0; i < l->n; i++) free(l->f[i].name); free(l->f); memset(l, 0, sizeof(*l)); }
static uint64_t zipSize(const char *path) { struct stat st; return (path && stat(path, &st) == 0) ? (uint64_t)st.st_size : 0; }

static int savesEnabled(void) { return g_savesZip && *g_savesZip && access(g_savesZip, R_OK | W_OK) == 0; }
static int zscanFile(ZScan *, const char *);
static int createEmptyZip(const char *p) {
    FILE *f = fopen(p, "wb"); if (!f) return 0;
    unsigned char e[22]; memset(e, 0, sizeof(e));
    e[0] = 0x50; e[1] = 0x4b; e[2] = 0x05; e[3] = 0x06;
    int ok = fwrite(e, 1, sizeof(e), f) == sizeof(e);
    fclose(f); return ok;
}

static char *zipAbs(const char *p) {
    char t[8192]; snprintf(t, sizeof(t), "%s", p);
    for (char *c = t; *c; c++) if (*c == '\\') *c = '/';
    char abs[16384];
    if (t[0] == '/') snprintf(abs, sizeof(abs), "%s", t);
    else if (t[1] == ':' && t[2] == '/') {

        snprintf(abs, sizeof(abs), "%s", t);
    } else { char cwd[4096]; if (!getcwd(cwd, sizeof(cwd))) strcpy(cwd, ".");
             snprintf(abs, sizeof(abs), "%s/%s", cwd, t); }
    return xstrdup(abs);
}

static int setSavesZip(const char *p, int create) {
    if (!p || !*p) { free(g_savesZip); g_savesZip = NULL; return 1; }
    char *abs = zipAbs(p);
    struct stat st; int ok = 1;
    if (stat(abs, &st) != 0) ok = create && createEmptyZip(abs);
    else if (st.st_size == 0) ok = create && createEmptyZip(abs);
    else { ZScan z; ok = zscanFile(&z, abs); if (z.ok) zfree(&z); }
    if (ok) { free(g_savesZip); g_savesZip = abs; return 1; }
    free(abs); return 0;
}
static int zscanFile(ZScan *z, const char *path) {
    memset(z, 0, sizeof(*z));
    if (!path) return 0;
    FILE *f = fopen(path, "rb"); if (!f) return 0;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return 0; }
    long long fsz = ftell(f);
    long long tlsz = fsz < (1 << 20) ? fsz : (1 << 20);
    if (tlsz < 22) { fclose(f); return 0; }
    if (fseek(f, fsz - tlsz, SEEK_SET) != 0) { fclose(f); return 0; }
    char *tail = (char *)malloc((size_t)tlsz);
    if (!tail || fread(tail, 1, (size_t)tlsz, f) != (size_t)tlsz) { free(tail); fclose(f); return 0; }
    long long eo = -1;
    for (long long i = tlsz - 22; i >= 0; i--) if (rd32(tail + i) == 0x06054b50u) { eo = i; break; }
    if (eo < 0) { free(tail); fclose(f); return 0; }
    unsigned n = rd16(tail + eo + 10); uint32_t cds = rd32(tail + eo + 12), cdo = rd32(tail + eo + 16);
    uint64_t cdSize = cds, cdOff = cdo;
    if (n == 0xffff || cds == 0xffffffffu || cdo == 0xffffffffu) {
        long long loc = eo - 20;
        if (loc >= 0 && rd32(tail + loc) == 0x07064b50u) {
            uint64_t z64 = rd64(tail + loc + 8);
            char z[56]; if (fseek(f, (long long)z64, SEEK_SET) == 0 && fread(z, 1, 56, f) == 56 && rd32(z) == 0x06064b50u) {
                cdSize = rd64(z + 40); cdOff = rd64(z + 48);
            }
        }
    }
    free(tail);
    if (cdOff > (uint64_t)fsz || cdSize > (uint64_t)fsz || cdOff + cdSize > (uint64_t)fsz || cdSize > (64u << 20)) { fclose(f); return 0; }
    char *cd = (char *)malloc((size_t)cdSize);
    if (!cd || fseek(f, (long long)cdOff, SEEK_SET) != 0 || fread(cd, 1, (size_t)cdSize, f) != (size_t)cdSize) { free(cd); fclose(f); return 0; }
    size_t i = 0;
    while (i + 46 <= cdSize && rd32(cd + i) == 0x02014b50u) {
        unsigned method = rd16(cd + i + 10);
        uint32_t crc = rd32(cd + i + 16), cs = rd32(cd + i + 20), us = rd32(cd + i + 24);
        unsigned nl = rd16(cd + i + 28), el = rd16(cd + i + 30), cl = rd16(cd + i + 32);
        if (i + 46 + nl + el + cl > cdSize) break;
        char *name = xstrndup(cd + i + 46, nl);
        uint64_t lh = rd32(cd + i + 42), size = cs;
        if (cs == 0xffffffffu || us == 0xffffffffu || lh == 0xffffffffu) {
            const char *ex = cd + i + 46 + nl; size_t p = 0;
            while (p + 4 <= el) {
                unsigned id = rd16(ex + p), sz = rd16(ex + p + 2); const char *d = ex + p + 4; size_t q = 0;
                if (id == 0x0001) {
                    if (us == 0xffffffffu && q + 8 <= sz) { size = rd64(d + q); q += 8; }
                    if (cs == 0xffffffffu && q + 8 <= sz) q += 8;
                    if (lh == 0xffffffffu && q + 8 <= sz) { lh = rd64(d + q); q += 8; }
                    break;
                }
                p += 4 + sz;
            }
        }
        if (method == 0) { ZEnt e; e.name = name; e.lh = lh; e.data = 0; e.size = size; e.crc = crc; zpush(z, e); }
        else free(name);
        i += 46 + nl + el + cl;
    }
    free(cd);
    for (size_t k = 0; k < z->n; k++) {
        char lh[30];
        if (fseek(f, (long long)z->es[k].lh, SEEK_SET) == 0 && fread(lh, 1, 30, f) == 30 && rd32(lh) == 0x04034b50u)
            z->es[k].data = z->es[k].lh + 30 + rd16(lh + 26) + rd16(lh + 28);
        else z->es[k].size = 0;
    }
    fclose(f); z->cdOff = cdOff; z->path = xstrdup(path); z->ok = 1; return 1;
}

static int zscan(ZScan *z) { memset(z, 0, sizeof(*z)); return savesEnabled() ? zscanFile(z, g_savesZip) : 0; }
static int zalive(const ZScan *z, const char *name) {
    int lr = -1, lt = -1; char *t = (char *)malloc(strlen(name) + 6);
    sprintf(t, "tomb/%s", name);
    for (size_t i = 0; i < z->n; i++) { if (strcmp(z->es[i].name, name) == 0) lr = (int)i; if (strcmp(z->es[i].name, t) == 0) lt = (int)i; }
    free(t); return lr >= 0 && lt < lr;
}
static int zread(const ZScan *z, const char *name, Buf *out) {
    binit(out);
    if (!zalive(z, name)) return 0;
    const ZEnt *e = NULL;
    for (size_t i = 0; i < z->n; i++) if (strcmp(z->es[i].name, name) == 0) e = &z->es[i];
    if (!e) return 0;
    if (e->size == 0) return 1;
    FILE *f = fopen(z->path ? z->path : g_savesZip, "rb"); if (!f) return 0;
    if (fseek(f, (long long)e->data, SEEK_SET) != 0) { fclose(f); return 0; }
    char *tmp = (char *)malloc((size_t)e->size);
    int ok = tmp && fread(tmp, 1, (size_t)e->size, f) == e->size;
    fclose(f);
    if (ok) { bput(out, tmp, (size_t)e->size); }
    free(tmp); return ok;
}
static void zlist(const ZScan *z, const char *pre, ZList *out) {
    memset(out, 0, sizeof(*out));
    for (size_t i = 0; i < z->n; i++) {
        const char *nm = z->es[i].name;
        if (strncmp(nm, pre, strlen(pre)) != 0 || strncmp(nm, "tomb/", 5) == 0 || !zalive(z, nm)) continue;
        int dup = 0; for (size_t k = 0; k < out->n; k++) if (strcmp(out->f[k].name, nm) == 0) dup = 1;
        if (!dup) zlpush(out, nm, z->es[i].size);
    }
}
static void cdRecord(Buf *o, const char *name, uint64_t lh, uint64_t size, uint32_t crc) {
    put32(o, 0x02014b50); put16(o, 20); put16(o, 20); put16(o, 0x800); put16(o, 0);
    put16(o, 0); put16(o, 0); put32(o, crc); put32(o, (uint32_t)size); put32(o, (uint32_t)size);
    put16(o, (unsigned)strlen(name)); put16(o, 0); put16(o, 0); put16(o, 0); put16(o, 0); put32(o, 0); put32(o, (uint32_t)lh);
    bputs(o, name);
}

static int zput(const char *name, const char *data, size_t len) {
    if (!savesEnabled()) return 0;
    ZScan z; if (!zscan(&z)) { z.ok = 1; z.cdOff = zipSize(g_savesZip); }
    uint64_t at = z.cdOff;
    uint32_t crc = crc32s(data, len);
    Buf local; binit(&local);
    put32(&local, 0x04034b50); put16(&local, 20); put16(&local, 0x800); put16(&local, 0); put16(&local, 0); put16(&local, 0);
    put32(&local, crc); put32(&local, (uint32_t)len); put32(&local, (uint32_t)len);
    put16(&local, (unsigned)strlen(name)); put16(&local, 0); bputs(&local, name);
    bput(&local, data, len);
    Buf cd; binit(&cd);

    size_t kept = 0; ZEnt *keep = (ZEnt *)calloc(z.n + 1, sizeof(ZEnt));
    for (size_t i = 0; i < z.n; i++) {
        if (strncmp(z.es[i].name, "tomb/", 5) == 0 || !zalive(&z, z.es[i].name)) continue;
        int found = -1; for (size_t k = 0; k < kept; k++) if (strcmp(keep[k].name, z.es[i].name) == 0) found = (int)k;
        if (found >= 0) keep[found] = z.es[i]; else keep[kept++] = z.es[i];
    }
    for (size_t k = 0; k < kept; k++) cdRecord(&cd, keep[k].name, keep[k].lh, keep[k].size, keep[k].crc);
    cdRecord(&cd, name, at, len, crc);
    Buf eocd; binit(&eocd);
    put32(&eocd, 0x06054b50); put16(&eocd, 0); put16(&eocd, 0);
    put16(&eocd, (unsigned)(kept + 1)); put16(&eocd, (unsigned)(kept + 1));
    put32(&eocd, (uint32_t)cd.n); put32(&eocd, (uint32_t)(at + local.n)); put16(&eocd, 0);
    Buf tail; binit(&tail);
    bput(&tail, local.p, local.n); bput(&tail, cd.p, cd.n); bput(&tail, eocd.p, eocd.n);
    int ok = 0;
    const char *zp = g_savesZip;
    FILE *f = fopen(zp, "r+b");
    if (f) {
        if (fseek(f, (long long)at, SEEK_SET) == 0 && fwrite(tail.p, 1, tail.n, f) == tail.n) {
            fflush(f);
            if (ftruncate(fileno(f), (off_t)(at + tail.n)) == 0) ok = 1;
        }
        fclose(f);
    }
    if (!ok) {

        char *np = (char *)malloc(strlen(zp) + 8), *op = (char *)malloc(strlen(zp) + 8);
        sprintf(np, "%s.new", zp); sprintf(op, "%s.old", zp);
        FILE *src = fopen(zp, "rb");
        if (src) {
            FILE *dst = fopen(np, "wb");
            if (dst) {
                char buf[65536]; uint64_t remain = at; int cpok = 1;
                while (remain > 0) {
                    size_t want = remain > sizeof(buf) ? sizeof(buf) : (size_t)remain;
                    size_t got = fread(buf, 1, want, src);
                    if (!got || fwrite(buf, 1, got, dst) != got) { cpok = 0; break; }
                    remain -= got;
                }
                if (cpok && fwrite(tail.p, 1, tail.n, dst) == tail.n) cpok = 1; else cpok = 0;
                fclose(dst);
                if (cpok) {
                    unlink(op);
                    if (rename(zp, op) == 0 && rename(np, zp) == 0) { unlink(op); ok = 1; }
                    else { rename(op, zp); unlink(np); }
                } else unlink(np);
            } else unlink(np);
            fclose(src);
        }
        free(np); free(op);
    }
    bfree(&local); bfree(&cd); bfree(&eocd); bfree(&tail); free(keep); zfree(&z);
    return ok;
}
static int zremove(const char *name) { char *t = (char *)malloc(strlen(name) + 6); sprintf(t, "tomb/%s", name); int r = zput(t, "", 0); free(t); return r; }
static char *saveKey(const char *ip, const char *slot, const char *ext) {
    char *c = ipClean(ip); Buf b; binit(&b); bfmt(&b, "saves/%s/%s%s", c, slot, ext); free(c); return btake(&b);
}
static char *sdKey(const char *ip, const char *name) {
    char *c = ipClean(ip); Buf b; binit(&b); bfmt(&b, "saves/%s/sd_card/%s", c, name); free(c); return btake(&b);
}

typedef struct { int port; int audio, exam, hasSpeed; double speed; } Config;
static Config g_cfg;
static volatile unsigned long g_cfgRev = 0;
#define LOG_MAX 240
#define LOG_LEN 512
static char g_logBuf[LOG_MAX][LOG_LEN];
static int g_logCount = 0;
static unsigned long g_logSeq = 0;
static pthread_mutex_t g_apiMtx = PTHREAD_MUTEX_INITIALIZER;
static void logLine(const char *s) {
    pthread_mutex_lock(&g_logMtx);
    printf("%s\n", s); fflush(stdout);
    if (s) { snprintf(g_logBuf[g_logCount % LOG_MAX], LOG_LEN, "%s", s); g_logCount++; g_logSeq++; }
    pthread_mutex_unlock(&g_logMtx);
}

typedef struct { char *method, *path, *query, *body, *ip; size_t bodyLen; } Req;
typedef struct { int code; const char *type; Buf body; } Resp;
static void respInit(Resp *r) { r->code = 200; r->type = "application/json; charset=utf-8"; binit(&r->body); }
static Resp jresp(JV *v, int code) { Resp r; respInit(&r); r.code = code; char *s = jdumps(v); bputs(&r.body, s); free(s); jfree(v); return r; }
static Resp fail(const char *err, int code) { JV *v = jnew(J_OBJ); jset(v, "ok", jbool(0)); jset(v, "err", jstr(err)); return jresp(v, code); }
static Resp okResp(void) { JV *v = jnew(J_OBJ); jset(v, "ok", jbool(1)); return jresp(v, 200); }
static const char *mimeOf(const char *name) {
    const char *p = strrchr(name, '.'); if (!p) return "application/octet-stream";
    if (strcasecmp(p, ".html") == 0 || strcasecmp(p, ".htm") == 0) return "text/html; charset=utf-8";
    if (strcasecmp(p, ".js") == 0) return "application/javascript; charset=utf-8";
    if (strcasecmp(p, ".css") == 0) return "text/css; charset=utf-8";
    if (strcasecmp(p, ".json") == 0) return "application/json; charset=utf-8";
    if (strcasecmp(p, ".mp3") == 0) return "audio/mpeg";
    if (strcasecmp(p, ".wav") == 0) return "audio/wav";
    if (strcasecmp(p, ".png") == 0) return "image/png";
    if (strcasecmp(p, ".jpg") == 0 || strcasecmp(p, ".jpeg") == 0) return "image/jpeg";
    if (strcasecmp(p, ".gif") == 0) return "image/gif";
    if (strcasecmp(p, ".svg") == 0) return "image/svg+xml";
    if (strcasecmp(p, ".woff2") == 0) return "font/woff2";
    if (strcasecmp(p, ".woff") == 0) return "font/woff";
    if (strcasecmp(p, ".ttf") == 0) return "font/ttf";
    return "application/octet-stream";
}
static char *staticPath(const char *rawPath) {
    char *rel = urlDecode(rawPath);
    char *q = strchr(rel, '?'); if (q) *q = 0;
    while (*rel == '/') memmove(rel, rel + 1, strlen(rel));
    if (!*rel) { free(rel); rel = xstrdup("index.html"); }
    if (strstr(rel, "..") || strstr(rel, "cloud_saves") || strchr(rel, ':') || rel[0] == '\\' || strchr(rel, '\\')) { free(rel); return NULL; }
    return rel;
}
static int diskRead(const char *p, Buf *out) {
    FILE *f = fopen(p, "rb"); if (!f) return 0;
    char b[65536]; size_t n;
    while ((n = fread(b, 1, sizeof(b), f)) > 0) bput(out, b, n);
    fclose(f); return 1;
}
static Resp serveStatic(const char *rawPath) {
    Resp r; respInit(&r);
    if (strcmp(rawPath, "/favicon.ico") == 0) { r.code = 204; r.type = "image/x-icon"; return r; }
    char *rel = staticPath(rawPath);
    if (!rel) return fail("not found", 404);
    Buf data; binit(&data);
    ZScan z;
    int got = zscanFile(&z, g_self) && zread(&z, rel, &data);
    if (z.ok) zfree(&z);
    if (!got) {
        char *p1 = (char *)malloc(strlen(g_root) + strlen(rel) + 16);
        char *p2 = (char *)malloc(strlen(g_root) + strlen(rel) + 8);
        sprintf(p1, "%s/web/%s", g_root, rel); sprintf(p2, "%s/%s", g_root, rel);
        got = diskRead(p1, &data) || diskRead(p2, &data);
        free(p1); free(p2);
    }
    if (got) { r.code = 200; r.type = mimeOf(rel); r.body = data; free(rel); return r; }
    free(rel); bfree(&data); return fail("not found", 404);
}
static Resp apiConfig(void) {
    JV *v = jnew(J_OBJ); jset(v, "ok", jbool(1));
    jset(v, "rev", jnum((double)g_cfgRev));
    jset(v, "minSec", g_cfg.hasSpeed ? jnum(g_cfg.speed) : jnull());
    jset(v, "audio", jbool(g_cfg.audio)); jset(v, "exam", jbool(g_cfg.exam));
    jset(v, "examMode", jbool(g_cfg.exam)); jset(v, "examOn", jbool(g_cfg.exam));
    return jresp(v, 200);
}
static Resp apiSlots(const char *ip) {
    ZScan z; zscan(&z);
    char *c = ipClean(ip); Buf pre; binit(&pre); bfmt(&pre, "saves/%s/", c);
    ZList fs; zlist(&z, pre.p, &fs);
    JV *arr = jnew(J_ARR);
    for (size_t i = 0; i < fs.n; i++) {
        const char *rest = fs.f[i].name + pre.n;
        size_t rl = strlen(rest);
        if (strchr(rest, '/') || rl < 5 || strcmp(rest + rl - 5, ".json") != 0) continue;
        Buf raw; if (!zread(&z, fs.f[i].name, &raw)) { bfree(&raw); continue; }
        JV *j = jparseStr(raw.p ? raw.p : ""), *d = jget(j, "data");
        JV *o = jnew(J_OBJ);
        char *slot = xstrndup(rest, rl - 5); jset(o, "slot", jstr(slot)); free(slot);
        JV *sa = jget(d, "savedAt"), *cn = jget(d, "classNo");
        jset(o, "savedAt", sa ? (sa->t == J_STR ? jstr(sa->s) : jstr("")) : jstr(""));
        jset(o, "classNo", cn ? jnum(cn->num) : jnum(1));
        jpush(arr, o); jfree(j); bfree(&raw);
    }
    JV *v = jnew(J_OBJ); jset(v, "ok", jbool(1)); jset(v, "ip", jstr(c)); jset(v, "slots", arr);
    zlfree(&fs); bfree(&pre); free(c); zfree(&z);
    return jresp(v, 200);
}
static Resp apiSave(const Req *q) {
    JV *b = jparseStr(q->body ? q->body : "");
    const char *slot = jgets(b, "slot");
    if (!safeSlot(slot)) { jfree(b); return fail("存档名不合法（1-40位中文/字母/数字/_-）", 400); }
    JV *out = jnew(J_OBJ); jset(out, "slot", jstr(slot));
    char *c = ipClean(q->ip); jset(out, "ip", jstr(c));
    JV *d = jget(b, "data");
    if (d) {   char *s = jdumps(d); JV *cp = jparseStr(s); free(s); jset(out, "data", cp); }
    else jset(out, "data", jnew(J_OBJ));
    char *s = jdumps(out); char *key = saveKey(q->ip, slot, ".json");
    int ok = zput(key, s, strlen(s));
    if (ok) { Buf lg; binit(&lg); bfmt(&lg, "   ☁️ 云存档写入 %s/%s.json（内嵌 zip）", c, slot); logLine(lg.p); bfree(&lg); }
    free(s); free(key); free(c); jfree(out); jfree(b);
    return ok ? okResp() : fail("写入失败（无法改写自身 zip）", 500);
}
static Resp apiLoad(const Req *q, const char *slot) {
    if (!safeSlot(slot)) return fail("存档名不合法", 400);
    char *key = saveKey(q->ip, slot, ".json"); ZScan z; zscan(&z); Buf raw;
    int got = zread(&z, key, &raw); zfree(&z); free(key);
    if (!got) { bfree(&raw); return fail("存档不存在", 404); }
    JV *j = jparseStr(raw.p ? raw.p : "");
    JV *v = jnew(J_OBJ); jset(v, "ok", jbool(1)); jset(v, "data", j);
    bfree(&raw); return jresp(v, 200);
}
static Resp apiDelete(const Req *q, const char *slot) {
    if (!safeSlot(slot)) return fail("存档名不合法", 400);
    char *key = saveKey(q->ip, slot, ".json"); int ok = zremove(key); free(key);
    if (!ok) return fail("删除失败", 500);
    char *g = saveKey(q->ip, slot, ".gta67"); zremove(g); free(g);
    return okResp();
}
static Resp apiGtaLoad(const Req *q, const char *slot) {
    if (!safeSlot(slot)) return fail("存档名不合法", 400);
    char *key = saveKey(q->ip, slot, ".gta67"); ZScan z; zscan(&z); Buf raw;
    int got = zread(&z, key, &raw); zfree(&z); free(key);
    JV *v = jnew(J_OBJ); jset(v, "ok", jbool(1));
    if (got && raw.p && raw.n) { JV *d = jparseStr(raw.p); jset(v, "data", d); }
    else jset(v, "data", jnull());
    bfree(&raw); return jresp(v, 200);
}
static Resp apiGtaSave(const Req *q) {
    JV *b = jparseStr(q->body ? q->body : ""); const char *slot = jgets(b, "slot");
    if (!safeSlot(slot)) { jfree(b); return fail("存档名不合法（1-40位中文/字母/数字/_-）", 400); }
    JV *d = jget(b, "data"); char *s = d ? jdumps(d) : xstrdup("{}");
    char *key = saveKey(q->ip, slot, ".gta67"); int ok = zput(key, s, strlen(s));
    if (ok) { char *c = ipClean(q->ip); Buf lg; binit(&lg); bfmt(&lg, "   ☁️ GTA67 云存档写入 %s/%s.gta67（内嵌 zip）", c, slot); logLine(lg.p); bfree(&lg); free(c); }
    free(s); free(key); jfree(b);
    return ok ? okResp() : fail("写入失败", 500);
}
static unsigned long long sdUsed(const char *ip) {
    char *c = ipClean(ip); Buf pre; binit(&pre); bfmt(&pre, "saves/%s/sd_card/", c);
    ZScan z; zscan(&z); ZList fs; zlist(&z, pre.p, &fs);
    unsigned long long t = 0;
    for (size_t i = 0; i < fs.n; i++) if (safeSdName(fs.f[i].name + pre.n)) t += fs.f[i].size;
    zlfree(&fs); zfree(&z); bfree(&pre); free(c); return t;
}
static Resp apiSdList(const char *ip) {
    char *c = ipClean(ip); Buf pre; binit(&pre); bfmt(&pre, "saves/%s/sd_card/", c);
    ZScan z; zscan(&z); ZList fs; zlist(&z, pre.p, &fs);
    JV *arr = jnew(J_ARR);
    for (size_t i = 0; i < fs.n; i++) {
        const char *name = fs.f[i].name + pre.n; if (!safeSdName(name)) continue;
        JV *o = jnew(J_OBJ); jset(o, "name", jstr(name)); jset(o, "size", jnum((double)fs.f[i].size)); jpush(arr, o);
    }
    JV *v = jnew(J_OBJ); jset(v, "ok", jbool(1)); jset(v, "files", arr);
    jset(v, "used", jnum((double)sdUsed(ip))); jset(v, "cap", jnum((double)SD_CAP));
    zlfree(&fs); zfree(&z); bfree(&pre); free(c); return jresp(v, 200);
}
static Resp apiSdRead(const char *ip, const char *name) {
    if (!safeSdName(name)) return fail("文件名不合法", 400);
    char *key = sdKey(ip, name); ZScan z; zscan(&z); Buf raw;
    int got = zread(&z, key, &raw); zfree(&z); free(key);
    if (!got) { bfree(&raw); return fail("文件不存在", 404); }
    JV *v = jnew(J_OBJ); jset(v, "ok", jbool(1)); jset(v, "content", jstr(raw.p ? raw.p : ""));
    bfree(&raw); return jresp(v, 200);
}
static Resp apiSdWrite(const Req *q) {
    JV *b = jparseStr(q->body ? q->body : "");
    const char *name = jgets(b, "slot"), *unused = NULL; (void)unused;
    name = jgets(b, "name");
    JV *cv = jget(b, "content"); const char *content = (cv && cv->t == J_STR) ? cv->s : "";
    if (!safeSdName(name)) { jfree(b); return fail("只支持 .txt / .html 文件名", 400); }
    char *key = sdKey(q->ip, name); ZScan z; zscan(&z); Buf old;
    unsigned long long olds = 0;
    if (zread(&z, key, &old)) olds = (unsigned long long)old.n;
    bfree(&old); zfree(&z);
    unsigned long long used = sdUsed(q->ip);
    size_t clen = strlen(content);
    if (used - olds + clen > SD_CAP) { free(key); jfree(b); return fail("SD 卡已满（64 GB）", 403); }
    int ok = zput(key, content, clen);
    if (ok) { char *c = ipClean(q->ip); Buf lg; binit(&lg); bfmt(&lg, "   💾 SD 卡写入 %s/sd_card/%s（%zu B，内嵌 zip）", c, name, clen); logLine(lg.p); bfree(&lg); free(c); }
    free(key); jfree(b);
    return ok ? okResp() : fail("写入失败", 500);
}
static Resp apiSdDelete(const char *ip, const char *name) {
    if (!safeSdName(name)) return fail("文件名不合法", 400);
    char *key = sdKey(ip, name); int ok = zremove(key); free(key);
    return ok ? okResp() : fail("删除失败", 500);
}
static Resp dispatch(const Req *q) {
    char *slot = qget(q->query, "slot"), *name = qget(q->query, "name");
    Resp r;

    if (strncmp(q->path, "/api/", 5) == 0 &&
        strcmp(q->path, "/api/ping") != 0 && strcmp(q->path, "/api/config") != 0 && !savesEnabled()) {
        free(slot); free(name);
        return fail("云存档未启用（未选择 .zip 存档文件）", 404);
    }
    if (strcmp(q->path, "/api/ping") == 0) {
        JV *v = jnew(J_OBJ); char *c = ipClean(q->ip);
        int on = savesEnabled();
        jset(v, "ok", jbool(on)); jset(v, "ip", jstr(c)); jset(v, "mode", jstr(on ? "cloud" : "local"));
        jset(v, "saves", on ? jstr(g_savesZip) : jnull()); free(c);
        r = jresp(v, 200);
    } else if (strcmp(q->path, "/api/config") == 0) r = apiConfig();
    else if (strcmp(q->path, "/api/slots") == 0) r = apiSlots(q->ip);
    else if (strcmp(q->path, "/api/load") == 0 && strcmp(q->method, "GET") == 0) r = apiLoad(q, slot);
    else if (strcmp(q->path, "/api/delete") == 0 && strcmp(q->method, "GET") == 0) r = apiDelete(q, slot);
    else if (strcmp(q->path, "/api/save") == 0 && strcmp(q->method, "POST") == 0) r = apiSave(q);
    else if (strcmp(q->path, "/api/gta/load") == 0 && strcmp(q->method, "GET") == 0) r = apiGtaLoad(q, slot);
    else if (strcmp(q->path, "/api/gta/save") == 0 && strcmp(q->method, "POST") == 0) r = apiGtaSave(q);
    else if (strcmp(q->path, "/api/sd/list") == 0 && strcmp(q->method, "GET") == 0) r = apiSdList(q->ip);
    else if (strcmp(q->path, "/api/sd/read") == 0 && strcmp(q->method, "GET") == 0) r = apiSdRead(q->ip, name);
    else if (strcmp(q->path, "/api/sd/delete") == 0 && strcmp(q->method, "GET") == 0) r = apiSdDelete(q->ip, name);
    else if (strcmp(q->path, "/api/sd/write") == 0 && strcmp(q->method, "POST") == 0) r = apiSdWrite(q);
    else if (strncmp(q->path, "/api/", 5) == 0) r = fail("not found", 404);
    else if (strcmp(q->method, "GET") != 0 && strcmp(q->method, "HEAD") != 0) r = fail("not found", 404);
    else r = serveStatic(q->path);
    free(slot); free(name); return r;
}
static const char *reason(int c) {
    switch (c) { case 200: return "OK"; case 204: return "No Content"; case 400: return "Bad Request";
    case 403: return "Forbidden"; case 404: return "Not Found"; case 500: return "Internal Server Error"; }
    return "OK";
}
typedef struct { int fd; char *ip; } ClientArg;
static void *serveClient(void *arg);
static void *serverThread(void *arg);
static void spawnClient(int c, const char *ip) {
    pthread_t t; ClientArg *a = (ClientArg *)malloc(sizeof(ClientArg)); a->fd = c; a->ip = xstrdup(ip);
    if (pthread_create(&t, NULL, serveClient, a) == 0) pthread_detach(t);
    else { free(a->ip); free(a); close(c); }
}
static void spawnServer(void) { pthread_t t; if (pthread_create(&t, NULL, serverThread, NULL) == 0) pthread_detach(t); }
static void *serveClient(void *arg) {
    ClientArg *ca = (ClientArg *)arg; int c = ca->fd; char *peerIp = ca->ip; free(ca);
    Buf in; binit(&in); char buf[8192];
    for (;;) {
        int n = (int)recv(c, buf, sizeof(buf), 0);
        if (n <= 0) break;
        bput(&in, buf, (size_t)n);
        char *h = NULL;
        for (size_t i = 0; i + 3 < in.n; i++) if (memcmp(in.p + i, "\r\n\r\n", 4) == 0) { h = in.p + i; break; }
        if (!h) { if (in.n > 2 * 1024 * 1024) break; continue; }
        size_t hs = (size_t)(h - in.p);
        size_t cl = 0;
        { char *head = xstrndup(in.p, hs); for (char *p = head; *p; p++) *p = (char)tolower((unsigned char)*p);
          char *k = strstr(head, "content-length:"); if (k) cl = (size_t)strtoull(k + 15, NULL, 10); free(head); }
        if (in.n < hs + 4 + cl) { if (in.n > 8 * 1024 * 1024) break; continue; }
        break;
    }
    char *h = NULL;
    for (size_t i = 0; i + 3 < in.n; i++) if (memcmp(in.p + i, "\r\n\r\n", 4) == 0) { h = in.p + i; break; }
    if (!h) { bfree(&in); free(peerIp); close(c); return NULL; }
    size_t hs = (size_t)(h - in.p);
    char *head = xstrndup(in.p, hs);
    char *lineEnd = strstr(head, "\r\n"); size_t firstLen = lineEnd ? (size_t)(lineEnd - head) : strlen(head);
    char *first = xstrndup(head, firstLen);
    char method[32] = "", target[2048] = "", ver[32] = "";
    sscanf(first, "%31s %2047s %31s", method, target, ver);
    free(first);
    char *xff = NULL;
    if (lineEnd) {
        char *p = lineEnd + 2;
        while (*p) {
            char *e = strstr(p, "\r\n"); size_t ln = e ? (size_t)(e - p) : strlen(p);
            char *one = xstrndup(p, ln);
            if (strncasecmp(one, "x-forwarded-for:", 16) == 0) {
                char *v = one + 16; while (*v == ' ' || *v == '\t') v++;
                char *cm = strchr(v, ','); if (cm) *cm = 0;
                free(xff); xff = xstrdup(v);
            }
            free(one);
            if (!e) break;
            p = e + 2;
        }
    }
    Req q; memset(&q, 0, sizeof(q));
    q.method = xstrdup(method); q.ip = (xff && *xff) ? xstrdup(xff) : xstrdup(peerIp);
    char *qq = strchr(target, '?');
    q.path = qq ? xstrndup(target, (size_t)(qq - target)) : xstrdup(target);
    q.query = qq ? xstrdup(qq + 1) : xstrdup("");
    q.body = xstrndup(in.p + hs + 4, in.n - hs - 4); q.bodyLen = in.n - hs - 4;
    free(xff); free(head); free(peerIp); bfree(&in);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = dispatch(&q);
    pthread_mutex_unlock(&g_apiMtx);
    Buf out; binit(&out);
    const char *cc = (strncmp(q.path, "/api/", 5) == 0 || savesEnabled())
                     ? "Cache-Control: no-store\r\n" : "";
    bfmt(&out, "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %zu\r\n%sConnection: close\r\n\r\n",
         r.code, reason(r.code), r.type, (size_t)r.body.n, cc);
    if (strcmp(method, "HEAD") != 0) bput(&out, r.body.p, r.body.n);
    size_t off = 0;
    while (off < out.n) {
        size_t chunk = out.n - off > 8192 ? 8192 : out.n - off;
        int n = (int)send(c, out.p + off, (int)chunk, 0);
        if (n <= 0) break;
        off += (size_t)n;
    }
    close(c);
    if (strncmp(q.path, "/api/", 5) == 0) {
        Buf lg; binit(&lg); bfmt(&lg, "   %s %s%s%s  → %d", method, q.path, *q.query ? "?" : "", q.query, r.code);
        logLine(lg.p); bfree(&lg);
    }
    bfree(&out); bfree(&r.body);
    free(q.method); free(q.path); free(q.query); free(q.body); free(q.ip);
    return NULL;
}
static void *serverThread(void *unused) {
    (void)unused; g_srvBusy = 1;
    int s = (int)socket(AF_INET, SOCK_STREAM, 0);
    if (s < 0) { logLine("❌ 创建套接字失败"); g_srvBusy = 0; return NULL; }
    int on = 1; setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on));
    struct sockaddr_in a; memset(&a, 0, sizeof(a));
    a.sin_family = AF_INET; a.sin_addr.s_addr = INADDR_ANY; a.sin_port = htons((unsigned short)g_cfg.port);
    if (bind(s, (struct sockaddr *)&a, sizeof(a)) < 0 || listen(s, 32) < 0) {
        g_serverFailed = 1;
        Buf lg; binit(&lg); bfmt(&lg, "❌ 端口 %d 绑定失败（可能被占用，请在界面里换端口）", g_cfg.port); logLine(lg.p); bfree(&lg);
        close(s); g_running = 0; g_srvBusy = 0; return NULL;
    }
    g_listen = s; g_running = 1;
    { Buf lg; binit(&lg); bfmt(&lg, "🚀 服务已启动：http://localhost:%d/", g_cfg.port); logLine(lg.p); bfree(&lg); }
    { Buf lg; binit(&lg);
      bfmt(&lg, "   配音：%s  | 测试加速：", g_cfg.audio ? "开（年长女教师）" : "关（默认静音）");
      if (g_cfg.hasSpeed) bfmt(&lg, "1 游戏分钟 = %.3f 秒", g_cfg.speed); else bputs(&lg, "关（真实流速 60 秒/分钟）");
      bfmt(&lg, "  | 考试：%s", g_cfg.exam ? "开（每两节课一次 40 分钟）" : "关（默认）");
      logLine(lg.p); bfree(&lg); }
    logLine(savesEnabled() ? "   云存档：外挂 .zip 的 saves/<IP>/  ｜ SD 卡：saves/<IP>/sd_card/  ｜ GTA67：saves/<IP>/<存档名>.gta67  ｜ 每次请求重扫 zip" : "   云存档已禁用（未选择 .zip 存档文件）｜ 页面走浏览器本地缓存");
    while (g_running) {
        struct sockaddr_in peer; memset(&peer, 0, sizeof(peer)); socklen_t pl = sizeof(peer);
        int c = (int)accept(s, (struct sockaddr *)&peer, &pl);
        if (c < 0) { if (!g_running) break; usleep(20000); continue; }
        char *ip = ipClean(inet_ntoa(peer.sin_addr)); spawnClient(c, ip); free(ip);
    }
    if (g_listen == s) { close(s); g_listen = -1; }
    logLine("🛑 服务已停止"); g_srvBusy = 0; return NULL;
}
static void stopListen(void) {
    int s = g_listen; g_running = 0; g_listen = -1;
    if (s >= 0) { shutdown(s, 2); close(s); }
    for (int i = 0; i < 400 && g_srvBusy; i++) usleep(1000);
}
static int startServer(Config c) {
    if (g_running) return 0;
    for (int i = 0; i < 400 && g_srvBusy; i++) usleep(1000);
    g_cfg = c; g_cfgRev++; g_serverFailed = 0; spawnServer();
    for (int i = 0; i < 60 && !g_running && !g_serverFailed; i++) usleep(20000);
    return g_running;
}

static int startServerAuto(Config *c, int allowFallback) {
    int base = c->port, tries = allowFallback ? 20 : 1;
    for (int i = 0; i < tries; i++) {
        Config t = *c;
        t.port = base + i;
        if (t.port > 65535) break;
        if (startServer(t)) { c->port = t.port; return 1; }
    }
    return 0;
}

static void openBrowser(int port);
static int isWindows(void);
#ifdef __COSMOCC__
static int g_pendingDlg = 0;
static char g_detail[1024];
static char g_sdDetail[512];

#define NTCB   __attribute__((ms_abi))
typedef struct {
    uint32_t style; int64_t lpfnWndProc;
    int32_t cbClsExtra, cbWndExtra;
    int64_t hInstance, hIcon, hCursor, hbrBackground;
    const uint16_t *lpszMenuName, *lpszClassName;
} GuiWndClass;
typedef struct {
    int64_t hwnd; uint32_t message; uint64_t wParam; int64_t lParam;
    uint32_t time; int32_t pt_x, pt_y; uint32_t spare[2];
} GuiMsg;
typedef struct { int32_t l, t, r, b; } GuiRect;
typedef struct {
    int64_t hdc; int32_t fErase; GuiRect rcPaint;
    int32_t fRestore, fIncUpdate; uint8_t rgbReserved[32];
} GuiPaint;

extern uint16_t RegisterClass(const GuiWndClass *);
extern int64_t  CreateWindowEx(uint32_t, const uint16_t *, const uint16_t *, uint32_t,
                               int, int, int, int, int64_t, int64_t, int64_t, int64_t);
extern int64_t  DefWindowProc(int64_t, uint32_t, uint64_t, int64_t);
extern int32_t  ShowWindow(int64_t, int);
extern int32_t  GetMessage(GuiMsg *, int64_t, uint32_t, uint32_t);
extern int32_t  TranslateMessage(const GuiMsg *);
extern int64_t  DispatchMessage(const GuiMsg *);
extern void     PostQuitMessage(int32_t);
extern int64_t  LoadCursor(int64_t, const uint16_t *);
extern int32_t        MessageBox(int64_t, const uint16_t *, const uint16_t *, uint32_t);
extern int32_t        FreeConsole(void);
extern int64_t        GetConsoleWindow(void);
extern int64_t        GetModuleHandle(const char *);
extern int64_t        LoadLibraryA(const char *);
extern void    *      GetProcAddress(int64_t, const char *);
extern int64_t  BeginPaint(int64_t, GuiPaint *);
extern int32_t  EndPaint(int64_t, const GuiPaint *);
extern int32_t  DrawText(int64_t, const uint16_t *, int32_t, GuiRect *, uint32_t);
extern int32_t  FillRect(int64_t, const GuiRect *, int64_t);
extern int32_t  GetClientRect(int64_t, GuiRect *);
extern int32_t  InvalidateRect(int64_t, const GuiRect *, int32_t);
extern uintptr_t SetTimer(int64_t, uintptr_t, uint32_t, void *);
extern int32_t  KillTimer(int64_t, uintptr_t);
extern int64_t  SendMessage(int64_t, uint32_t, uint64_t, int64_t);
extern int32_t  SetWindowText(int64_t, const uint16_t *);
extern int32_t  GetWindowText(int64_t, uint16_t *, int32_t);
extern int32_t  UpdateWindow(int64_t);
extern int32_t  SetBkMode(int64_t, int32_t);
extern uint32_t SetTextColor(int64_t, uint32_t);
extern int32_t        DeleteObject(int64_t);

extern int64_t  CreateCompatibleDC(int64_t);
extern int64_t  CreateCompatibleBitmap(int64_t, int, int);
extern int64_t  SelectObject(int64_t, int64_t);
extern int32_t  DeleteDC(int64_t);
extern int32_t  BitBlt(int64_t, int, int, int, int, int64_t, int, int, uint32_t);
extern int32_t  DestroyWindow(int64_t);

#define WS_CHILD        0x40000000u
#define WS_VISIBLE      0x10000000u
#define WS_CLIPCHILDREN 0x02000000u
#define WS_CAPTION      0x00c00000u
#define WS_SYSMENU      0x00080000u
#define WS_MINIMIZEBOX  0x00020000u
#define ES_AUTOHSCROLL  0x00000080u
#define ES_NUMBER       0x00002000u
#define WM_CREATE       0x0001u
#define WM_DESTROY      0x0002u
#define WM_PAINT        0x000fu
#define WM_ERASEBKGND   0x0014u
#define WM_TIMER        0x0113u
#define WM_COMMAND      0x0111u
#define WM_LBUTTONDOWN  0x0201u
#define WM_LBUTTONUP    0x0202u
#define WM_MOUSEWHEEL   0x020au
#define DT_CENTER       0x0001u
#define DT_VCENTER      0x0004u
#define DT_WORDBREAK    0x0010u
#define DT_SINGLELINE   0x0020u
#define DT_NOPREFIX     0x0800u
#define DT_END_ELLIPSIS 0x8000u

#define C_BG        0x00f7f2f2u
#define C_WHITE     0x00ffffffu
#define C_TEXT      0x001e1c1cu
#define C_TEXT2     0x00938e8eu
#define C_LINE      0x00eae5e5u
#define C_FIELD     0x00fafafau
#define C_BLUE      0x00ff7a00u
#define C_BLUESEL   0x00ffe0ccu
#define C_GREEN     0x0059c734u
#define C_TRACK     0x00eae9e9u
#define C_RED       0x00303bffu
#define C_LOG_BG    0x00222222u

typedef int64_t (NTCB *FnCreateSolidBrush)(uint32_t);
typedef int64_t (NTCB *FnShellExecuteW)(int64_t, const uint16_t *, const uint16_t *, const uint16_t *, const uint16_t *, int);
typedef int32_t (NTCB *FnEnableWindow)(int64_t, int32_t);
static FnCreateSolidBrush pCreateSolidBrush = 0;
static FnShellExecuteW pShellExecuteW = 0;
static FnEnableWindow pEnableWindow = 0;

static void initGdi(void) {
#ifdef __COSMOCC__
    int64_t h = GetModuleHandle("gdi32.dll");
    if (!h) h = LoadLibraryA("gdi32.dll");
    if (h) { void *p = GetProcAddress(h, "CreateSolidBrush");
             if (p) pCreateSolidBrush = (FnCreateSolidBrush)(uintptr_t)p; }
    {
        int64_t sh = LoadLibraryA("shell32.dll");
        if (sh) { void *p = GetProcAddress(sh, "ShellExecuteW");
                  if (p) pShellExecuteW = (FnShellExecuteW)(uintptr_t)p; }
    }
    {
        int64_t uh = GetModuleHandle("user32.dll");
        if (!uh) uh = LoadLibraryA("user32.dll");
        if (uh) { void *p = GetProcAddress(uh, "EnableWindow");
                  if (p) pEnableWindow = (FnEnableWindow)(uintptr_t)p; }
    }
#endif
}

#define BRUSH_CACHE 24
static uint32_t g_bcColor[BRUSH_CACHE];
static int64_t g_bcBrush[BRUSH_CACHE];
static int g_bcN = 0;
static int64_t brushFor(uint32_t cr) {
    for (int i = 0; i < g_bcN; i++) if (g_bcColor[i] == cr) return g_bcBrush[i];
    int64_t b;
    if (pCreateSolidBrush) {
        b = pCreateSolidBrush(cr);
        if (g_bcN < BRUSH_CACHE) { g_bcColor[g_bcN] = cr; g_bcBrush[g_bcN] = b; g_bcN++; }
        else { DeleteObject(g_bcBrush[0]); memmove(&g_bcColor[0], &g_bcColor[1], (BRUSH_CACHE - 1) * sizeof(uint32_t));
               memmove(&g_bcBrush[0], &g_bcBrush[1], (BRUSH_CACHE - 1) * sizeof(int64_t));
               g_bcColor[BRUSH_CACHE - 1] = cr; g_bcBrush[BRUSH_CACHE - 1] = b; }
        return b;
    }
    int idx = 6;
    if (cr == C_BG || cr == C_TRACK || cr == C_FIELD) idx = 16;
    else if (cr == C_BLUE || cr == C_GREEN || cr == C_RED || cr == C_BLUESEL) idx = 14;
    else if (cr == C_TEXT || cr == C_LOG_BG || cr == C_TEXT2) idx = 9;
    return (int64_t)(uintptr_t)idx;
}
static void gdiFrameEnd(void) {
    if (!pCreateSolidBrush) return;
    for (int i = 0; i < g_bcN; i++) { DeleteObject(g_bcBrush[i]); }
    g_bcN = 0;
}
static uint32_t shade(uint32_t cr, int d) {
    int r = (int)(cr & 255) + d, g = (int)((cr >> 8) & 255) + d, b = (int)((cr >> 16) & 255) + d;
    if (r < 0) r = 0;
    if (r > 255) r = 255;
    if (g < 0) g = 0;
    if (g > 255) g = 255;
    if (b < 0) b = 0;
    if (b > 255) b = 255;
    return (uint32_t)(r | (g << 8) | (b << 16));
}
static uint32_t lerpC(uint32_t a, uint32_t b, double t) {
    int ar = a & 255, ag = (a >> 8) & 255, ab = (a >> 16) & 255;
    int br = b & 255, bg = (b >> 8) & 255, bb = (b >> 16) & 255;
    return (uint32_t)((int)(ar + (br - ar) * t) | ((int)(ag + (bg - ag) * t) << 8) | ((int)(ab + (bb - ab) * t) << 16));
}
static void fillC(int64_t dc, int x, int y, int w, int h, uint32_t cr) {
    if (w <= 0 || h <= 0) return;
    GuiRect r; r.l = x; r.t = y; r.r = x + w; r.b = y + h;
    int64_t br = brushFor(cr); FillRect(dc, &r, br);
}
static void fillRound(int64_t dc, int x, int y, int w, int h, int rad, uint32_t cr) {
    if (w <= 0 || h <= 0) return;
    if (rad < 0) rad = 0;
    if (rad > h / 2) rad = h / 2;
    if (rad > w / 2) rad = w / 2;
    if (rad <= 1) { fillC(dc, x, y, w, h, cr); return; }
    int rr = (rad - 1) * (rad - 1);
    for (int yy = 0; yy < h; yy++) {
        int dy = (yy < rad) ? (rad - 1 - yy) : (yy >= h - rad) ? (yy - (h - rad)) : -1;
        int dx = 0;
        if (dy >= 0) {
            for (int k = 0; k <= rad; k++) if (k * k + dy * dy <= rr) dx = rad - 1 - k;
            if (dx < 0) dx = 0;
        }
        fillC(dc, x + dx, y + yy, w - 2 * dx, 1, cr);
    }
}
static void fillEllipse(int64_t dc, int x, int y, int w, int h, uint32_t cr) {
    if (w <= 0 || h <= 0) return;
    int64_t rx = w / 2, ry = h / 2; if (rx < 1) rx = 1; if (ry < 1) ry = 1;
    int64_t rx2 = rx * rx, ry2 = ry * ry;
    for (int yy = 0; yy < h; yy++) {
        int64_t dy = yy - (int)ry, half = 0;
        for (int64_t k = 0; k <= rx; k++) if (k * k * ry2 + dy * dy * rx2 <= rx2 * ry2) half = k;
        if (half > 0) fillC(dc, x + (int)(rx - half), y + yy, (int)(half * 2), 1, cr);
    }
}

#ifdef __COSMOCC__
static size_t toWide(const char *src, uint16_t *out, size_t cap) {
    const unsigned char *p = (const unsigned char *)src; size_t n = 0;
    while (*p && n + 2 < cap) {
        unsigned cp;
        if (*p < 0x80) { cp = *p++; }
        else if ((*p & 0xe0) == 0xc0 && p[1]) { cp = ((p[0] & 0x1f) << 6) | (p[1] & 0x3f); p += 2; }
        else if ((*p & 0xf0) == 0xe0 && p[1] && p[2]) { cp = ((p[0] & 0x0f) << 12) | ((p[1] & 0x3f) << 6) | (p[2] & 0x3f); p += 3; }
        else { cp = '?'; p++; }
        if (cp < 0x10000) out[n++] = (uint16_t)cp;
        else { cp -= 0x10000; out[n++] = (uint16_t)(0xd800 + (cp >> 10)); out[n++] = (uint16_t)(0xdc00 + (cp & 0x3ff)); }
    }
    out[n] = 0; return n;
}
static void wideToUtf8(const uint16_t *w, char *out, size_t cap) {
    size_t n = 0;
    while (*w && n + 4 < cap) {
        unsigned cp = *w++;
        if (cp >= 0xd800 && cp <= 0xdbff && *w >= 0xdc00 && *w <= 0xdfff) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (*w - 0xdc00); w++;
        }
        if (cp < 0x80) out[n++] = (char)cp;
        else if (cp < 0x800) { out[n++] = (char)(0xc0 | (cp >> 6)); out[n++] = (char)(0x80 | (cp & 63)); }
        else if (cp < 0x10000) { out[n++] = (char)(0xe0 | (cp >> 12)); out[n++] = (char)(0x80 | ((cp >> 6) & 63)); out[n++] = (char)(0x80 | (cp & 63)); }
        else { out[n++] = (char)(0xf0 | (cp >> 18)); out[n++] = (char)(0x80 | ((cp >> 12) & 63));
               out[n++] = (char)(0x80 | ((cp >> 6) & 63)); out[n++] = (char)(0x80 | (cp & 63)); }
    }
    out[n] = 0;
}
static void drawTxt(int64_t dc, const uint16_t *s, int x, int y, int w, int h, uint32_t cr, uint32_t flags) {
    GuiRect r; r.l = x; r.t = y; r.r = x + w; r.b = y + h;
    SetBkMode(dc, 1); SetTextColor(dc, cr); DrawText(dc, s, -1, &r, flags);
}
static void drawTxtA(int64_t dc, const char *s, int x, int y, int w, int h, uint32_t cr, uint32_t flags) {
    uint16_t wb[1024]; toWide(s, wb, 1024); drawTxt(dc, wb, x, y, w, h, cr, flags);
}

enum { K_BTN = 1, K_TOGGLE, K_LIST, K_LOG };
#define UI_MAX 40
#define LIST_MAX 32
typedef struct {
    int id, kind, x, y, w, h;
    uint16_t label[64];
    int on, animTarget, enabled, hover, pressed;
    double anim;
    uint32_t color;
    char lines[LIST_MAX][256], aux[LIST_MAX][512];
    int nLines, sel, scroll, rowH;
} Ui;
static Ui g_ui[UI_MAX];
static int g_uiN = 0;
static int64_t g_guiMain = 0;
static int64_t g_editPort = 0, g_editSpeed = 0, g_editIp = 0, g_editPath = 0, g_editZip = 0;

static Ui *uiById(int id) { for (int i = 0; i < g_uiN; i++) if (g_ui[i].id == id) return &g_ui[i]; return 0; }
static Ui *hitUi(int x, int y) {
    for (int i = g_uiN - 1; i >= 0; i--) {
        Ui *c = &g_ui[i];
        if (x >= c->x && x < c->x + c->w && y >= c->y && y < c->y + c->h) return c;
    }
    return 0;
}
static void uiListClear(Ui *c) { c->nLines = 0; c->sel = -1; c->scroll = 0; }
static void uiListAdd(Ui *c, const char *line, const char *a) {
    if (c->nLines >= LIST_MAX) return;
    snprintf(c->lines[c->nLines], 256, "%s", line);
    snprintf(c->aux[c->nLines], 512, "%s", a ? a : "");
    c->nLines++;
}
static double easeOut(double t) { double u = 1.0 - t; return 1.0 - u * u * u; }
static Ui *addUi(int kind, int id, int x, int y, int w, int h, const char *label, uint32_t color, int rowH) {
    Ui *c = &g_ui[g_uiN++]; memset(c, 0, sizeof(*c));
    c->id = id; c->kind = kind; c->x = x; c->y = y; c->w = w; c->h = h;
    c->enabled = 1; c->color = color; c->rowH = rowH ? rowH : 22; c->sel = -1;
    if (label) toWide(label, c->label, 64);
    return c;
}
static int64_t makeEdit(int64_t parent, int x, int y, int w, int h, const char *text, int numberOnly) {
    uint16_t cls[32], wb[256]; toWide("EDIT", cls, 32); toWide(text, wb, 256);
    uint32_t st = WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | (numberOnly ? ES_NUMBER : 0);
    return CreateWindowEx(0, cls, wb, st, x, y, w, h, parent, 0, 0, 0);
}
static void editGet(int64_t h, char *out, size_t cap) {
    if (!h) { out[0] = 0; return; }
    uint16_t wb[1024]; wb[0] = 0; GetWindowText(h, wb, 1024); wideToUtf8(wb, out, cap);
}

enum {
    ID_PORT = 1, ID_SPEED, ID_IPEDIT, ID_PATHEDIT,
    ID_T_AUDIO, ID_T_EXAM, ID_T_SPEED,
    ID_START, ID_STOP, ID_BROWSER,
    ID_SAVES, ID_SDCARD, ID_LOG,
    ID_REFRESH, ID_SAVE_DEL, ID_SD_VIEW, ID_SD_DEL, ID_SD_IMPORT, ID_LOG_CLEAR,
    ID_ZIP_PICK, ID_ZIP_APPLY, ID_ZIP_NONE
};

static void paintUi(int64_t dc, Ui *c) {
    int x = c->x, y = c->y, W = c->w, H = c->h;
    if (c->kind == K_BTN) {
        uint32_t bg = c->enabled ? (c->color ? c->color : C_BLUE) : C_TRACK;
        if (c->hover && c->enabled) bg = shade(bg, -18);
        if (c->pressed && c->enabled) bg = shade(bg, -34);
        fillRound(dc, x, y + 1, W, H - 2, 11, bg);
        drawTxt(dc, c->label, x, y, W, H - 2, c->enabled ? C_WHITE : C_TEXT2,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
    } else if (c->kind == K_TOGGLE) {
        double a = easeOut(c->anim);
        uint32_t on = c->enabled ? C_GREEN : shade(C_GREEN, 55);
        uint32_t track = lerpC(c->enabled ? C_TRACK : shade(C_TRACK, -10), on, a);
        fillRound(dc, x, y + 1, W, H - 2, (H - 2) / 2, track);
        int kd = H - 6;
        int kx = x + 3 + (int)((W - 6 - kd) * a);
        int kw = kd + (c->pressed && c->enabled ? 3 : 0);
        fillEllipse(dc, kx - 1, y + 4, kw, kd, shade(C_TEXT2, 40));
        fillEllipse(dc, kx, y + 3, kw, kd, c->enabled ? C_WHITE : shade(C_WHITE, -16));
    } else if (c->kind == K_LIST) {
        fillRound(dc, x, y, W, H, 9, C_FIELD);
        int rows = H / c->rowH; if (rows < 1) rows = 1;
        for (int i = 0; i < rows; i++) {
            int idx = c->scroll + i; if (idx >= c->nLines) break;
            int ry = y + i * c->rowH;
            if (idx == c->sel) fillRound(dc, x + 3, ry + 1, W - 6, c->rowH - 2, 6, C_BLUESEL);
            uint16_t wb[512]; toWide(c->lines[idx], wb, 512);
            drawTxt(dc, wb, x + 10, ry, W - 20, c->rowH, C_TEXT,
                    DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
        }
        if (!c->nLines) drawTxtA(dc, "（空）", x + 12, y, W - 24, H, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    } else if (c->kind == K_LOG) {
        fillRound(dc, x, y, W, H, 9, C_LOG_BG);
        int rows = H / c->rowH; if (rows > 16) rows = 16;
        int total, start;
        pthread_mutex_lock(&g_logMtx);
        total = g_logCount;
        start = total > rows ? total - rows : 0;
        char snap[16][LOG_LEN]; int n = 0;
        for (int i = start; i < total && n < rows; i++) { snprintf(snap[n], LOG_LEN, "%s", g_logBuf[i % LOG_MAX]); n++; }
        pthread_mutex_unlock(&g_logMtx);
        for (int i = 0; i < n; i++) {
            uint16_t wb[1024]; toWide(snap[i], wb, 1024);
            drawTxt(dc, wb, x + 12, y + i * c->rowH, W - 24, c->rowH, 0x00e8e8e8u,
                    DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
        }
    }
}
#define DLG_MAX 256
#define DLG_ROWH 24
static int g_ovActive = 0, g_ovMode = 0, g_ovDown = 0;
static int g_pendingApply = 0;
static char g_dlgDir[4096], g_dlgSel[4096], g_dlgFilter[32];
static char g_dlgRows[DLG_MAX][4096], g_dlgLabel[DLG_MAX][512];
static int g_dlgIsDir[DLG_MAX], g_dlgN = 0, g_dlgSelIdx = -1, g_dlgScroll = 0;
static int dlgMatch(const char *n) {
    size_t l = strlen(n);
    if (strcmp(g_dlgFilter, ".zip") == 0) return l > 4 && strcasecmp(n + l - 4, ".zip") == 0;
    if (l > 4 && strcasecmp(n + l - 4, ".txt") == 0) return 1;
    if (l > 5 && strcasecmp(n + l - 5, ".html") == 0) return 1;
    return 0;
}
static void dlgAdd(const char *full, const char *label, int isdir) {
    if (g_dlgN >= DLG_MAX) return;
    snprintf(g_dlgRows[g_dlgN], 4096, "%s", full);
    snprintf(g_dlgLabel[g_dlgN], 512, "%s", label);
    g_dlgIsDir[g_dlgN] = isdir; g_dlgN++;
}
static void dlgLoadDir(const char *dir) {
    char d[4096]; snprintf(d, sizeof(d), "%s", dir);
    for (char *p = d; *p; p++) if (*p == '\\') *p = '/';
    g_dlgN = 0; g_dlgSelIdx = -1; g_dlgScroll = 0;
    DIR *dp = opendir(d);
    if (!dp) { Buf lg; binit(&lg); bfmt(&lg, "   ⚠️ 打不开目录 %.160s", d); logLine(lg.p); bfree(&lg); return; }
    snprintf(g_dlgDir, sizeof(g_dlgDir), "%s", d);
    char par[4096]; snprintf(par, sizeof(par), "%s", d);
    char *sl = strrchr(par, '/'); if (sl && sl != par) *sl = 0; else snprintf(par, sizeof(par), "/");
    dlgAdd(par, "📁 ..", 1);
    struct dirent *e;
    while ((e = readdir(dp))) {
        const char *n = e->d_name;
        if (!strcmp(n, ".") || !strcmp(n, "..")) continue;
        char full[8192]; snprintf(full, sizeof(full), "%s/%s", d, n);
        struct stat st; if (stat(full, &st) != 0 || !S_ISDIR(st.st_mode)) continue;
        char lab[512]; snprintf(lab, sizeof(lab), "📁 %.200s", n);
        dlgAdd(full, lab, 1);
    }
    rewinddir(dp);
    while ((e = readdir(dp))) {
        const char *n = e->d_name;
        if (!dlgMatch(n)) continue;
        char full[8192]; snprintf(full, sizeof(full), "%s/%s", d, n);
        struct stat st; if (stat(full, &st) == 0 && S_ISDIR(st.st_mode)) continue;
        dlgAdd(full, n, 0);
    }
    closedir(dp);
    Buf lg; binit(&lg); bfmt(&lg, "   📂 文件窗口目录 %.160s（%d 项）", d, g_dlgN); logLine(lg.p); bfree(&lg);
    if (g_guiMain) InvalidateRect(g_guiMain, 0, 0);
}
static void ovOpen(const char *startDir, const char *filter, int mode) {
    g_dlgSel[0] = 0; g_ovDown = 0; g_ovMode = mode; g_ovActive = 1;
    snprintf(g_dlgFilter, sizeof(g_dlgFilter), "%s", filter);
    dlgLoadDir(startDir);
    Buf lg; binit(&lg); bfmt(&lg, "   🗂 已打开文件选择窗口（%s）", filter); logLine(lg.p); bfree(&lg);
    if (g_guiMain) InvalidateRect(g_guiMain, 0, 0);
}
static void ovClose(void) {
    g_ovActive = 0; g_ovDown = 0;
    if (g_guiMain) InvalidateRect(g_guiMain, 0, 0);
}
static void ovPaint(int64_t dc, int ox, int oy) {
    fillRound(dc, ox - 3, oy - 3, 666, 506, 15, C_TEXT2);
    fillC(dc, ox, oy, 660, 500, C_BG);
    drawTxtA(dc, strcmp(g_dlgFilter, ".zip") == 0 ? "选择 .zip 存档文件" : "选择要导入 SD 卡的文件",
             ox + 20, oy + 12, 620, 34, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, ox + 16, oy + 52, 478, 32, 8, C_FIELD);
    drawTxtA(dc, g_dlgDir, ox + 26, oy + 54, 458, 28, C_TEXT, DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
    fillRound(dc, ox + 510, oy + 54, 120, 30, 9, C_BLUE);
    drawTxtA(dc, "转到", ox + 510, oy + 54, 120, 30, C_WHITE, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, ox + 20, oy + 96, 620, 300, 10, C_FIELD);
    int rows = 300 / DLG_ROWH;
    for (int i = 0; i < rows && g_dlgScroll + i < g_dlgN; i++) {
        int k = g_dlgScroll + i, y = oy + 96 + i * DLG_ROWH;
        if (k == g_dlgSelIdx) fillRound(dc, ox + 24, y + 1, 612, DLG_ROWH - 2, 6, C_BLUESEL);
        drawTxtA(dc, g_dlgLabel[k], ox + 34, y, 590, DLG_ROWH,
                 g_dlgIsDir[k] ? C_BLUE : C_TEXT, DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
    }
    if (!g_dlgN) drawTxtA(dc, "（此目录没有匹配的文件）", ox + 34, oy + 110, 590, 30, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, ox + 20, oy + 414, 110, 32, 9, C_WHITE);
    drawTxtA(dc, "上级", ox + 20, oy + 414, 110, 32, C_TEXT, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, ox + 420, oy + 414, 100, 32, 9, C_GREEN);
    drawTxtA(dc, "确定", ox + 420, oy + 414, 100, 32, C_WHITE, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, ox + 540, oy + 414, 100, 32, 9, C_RED);
    drawTxtA(dc, "取消", ox + 540, oy + 414, 100, 32, C_WHITE, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "点目录进入 · 选中文件后点确定 · 下方输入框可填目录再点「转到」", ox + 20, oy + 456, 620, 26, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
}
static int ovHit(int x, int y) {
    if (x >= 510 && x < 630 && y >= 54 && y < 84) return 1;
    if (x >= 20 && x < 130 && y >= 414 && y < 446) return 2;
    if (x >= 420 && x < 520 && y >= 414 && y < 446) return 3;
    if (x >= 540 && x < 640 && y >= 414 && y < 446) return 4;
    if (x >= 20 && x < 640 && y >= 96 && y < 396) {
        int k = g_dlgScroll + (y - 96) / DLG_ROWH;
        if (k >= 0 && k < g_dlgN) return 1000 + k;
    }
    return 0;
}
static void ovClick(int code) {
    if (code >= 1000) {
        int k = code - 1000;
        if (g_dlgIsDir[k]) { dlgLoadDir(g_dlgRows[k]); return; }
        g_dlgSelIdx = k;
        if (g_guiMain) InvalidateRect(g_guiMain, 0, 0);
    } else if (code == 1) {
        char d[4096];
        if (g_ovMode == 1) editGet(g_editZip, d, sizeof(d));
        else editGet(g_editPath, d, sizeof(d));
        if (d[0]) dlgLoadDir(d);
    } else if (code == 2) {
        if (g_dlgN) dlgLoadDir(g_dlgRows[0]);
    } else if (code == 3) {
        if (g_dlgSelIdx < 0 || g_dlgSelIdx >= g_dlgN || g_dlgIsDir[g_dlgSelIdx]) { logLine("   ⚠️ 请先选中一个文件"); return; }
        snprintf(g_dlgSel, sizeof(g_dlgSel), "%s", g_dlgRows[g_dlgSelIdx]);
        Buf lg; binit(&lg); bfmt(&lg, "   🗂 已选定：%.160s", g_dlgSel); logLine(lg.p); bfree(&lg);
        int mode = g_ovMode; ovClose(); g_pendingApply = mode;
    } else if (code == 4) {
        ovClose(); logLine("   ℹ️ 已取消文件选择");
        if (g_ovMode == 2) {
            char d[4096]; editGet(g_editPath, d, sizeof(d));
            if (d[0]) { logLine("   ℹ️ 改用填写的路径导入"); g_dlgSel[0] = 0; g_pendingApply = 3; }
        }
    }
}
static int dlgOpen(const char *startDir, const char *filter) {
    ovOpen(startDir, filter, strcmp(filter, ".zip") == 0 ? 1 : 2);
    return 0;
}

static void paintAll(int64_t dc) {
    GuiRect cr; GetClientRect(g_guiMain, &cr);
    int W = cr.r - cr.l, H = cr.b - cr.t;
    fillC(dc, 0, 0, W, H, C_BG);
    drawTxtA(dc, "舟土豆的英语课 · 启动器", 24, 10, 460, 44, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    char st[256];
    snprintf(st, sizeof(st), g_running ? "运行中  ·  http://localhost:%d/" : "已停止  ·  点「启动服务」开始", g_cfg.port);
    fillEllipse(dc, W - 370, 24, 12, 12, g_running ? C_GREEN : C_TEXT2);
    drawTxtA(dc, st, W - 350, 14, 330, 34, g_running ? C_TEXT : C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    fillC(dc, 20, 62, W - 40, 1, C_LINE);
    fillRound(dc, 20, 78, 448, 442, 16, C_WHITE);
    fillRound(dc, 480, 78, W - 500, 442, 16, C_WHITE);
    fillRound(dc, 20, 536, W - 40, H - 552, 16, C_WHITE);
    drawTxtA(dc, "服务控制", 40, 88, 200, 30, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "存档与 SD 卡", 500, 88, 240, 30, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "日志", 40, 540, 200, 28, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "端口", 40, 122, 60, 28, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, 96, 120, 96, 32, 9, C_FIELD);
    drawTxtA(dc, "（默认 8000，被占自动顺延）", 202, 122, 240, 28, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "配音", 40, 166, 200, 30, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "考试（每两节课一次）", 40, 212, 260, 30, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "测试加速（秒/游戏分钟）", 40, 258, 260, 30, C_TEXT, DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, 252, 256, 76, 30, 8, C_FIELD);
    fillC(dc, 40, 300, 408, 1, C_LINE);
    { char eff[256];
      if (g_cfg.hasSpeed) snprintf(eff, sizeof(eff), "当前生效：配音 %s · 考试 %s · 加速 %.3f 秒/分钟",
                                   g_cfg.audio ? "开" : "关", g_cfg.exam ? "开" : "关", g_cfg.speed);
      else snprintf(eff, sizeof(eff), "当前生效：配音 %s · 考试 %s · 真实流速",
                    g_cfg.audio ? "开" : "关", g_cfg.exam ? "开" : "关");
      drawTxtA(dc, eff, 40, 350, 410, 24, C_TEXT, DT_VCENTER | DT_SINGLELINE); }
    drawTxtA(dc, g_running ? "服务运行中：设置项已锁定，先点「停止服务」再修改"
                           : "可修改设置项：改完点「启动服务」生效，再刷新浏览器页面",
             40, 372, 410, 24, g_running ? C_TEXT2 : C_GREEN, DT_VCENTER | DT_SINGLELINE);
    fillC(dc, 40, 396, 408, 1, C_LINE);
    drawTxtA(dc, "外挂 .zip 存档文件（不写入 .com 自身）", 40, 398, 408, 24, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, 36, 420, 416, 30, 8, C_FIELD);
    { char zs[512];
      if (savesEnabled()) snprintf(zs, sizeof(zs), "☁️ 云存档已启用：%.140s", g_savesZip);
      else snprintf(zs, sizeof(zs), "💾 未选择 .zip：云存档已禁用，页面走浏览器本地缓存");
      drawTxtA(dc, zs, 40, 494, 410, 22, savesEnabled() ? C_GREEN : C_TEXT2, DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX); }
    drawTxtA(dc, "存档列表（来自 .zip · saves/<IP>/）", 500, 112, 300, 24, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    drawTxtA(dc, "IP", 820, 112, 24, 24, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, 844, 110, 116, 26, 7, C_FIELD);
    fillRound(dc, 496, 226, W - 532, 56, 9, C_FIELD);
    drawTxtA(dc, g_detail, 506, 230, W - 552, 50, C_TEXT, DT_WORDBREAK | DT_NOPREFIX);
    drawTxtA(dc, "SD 卡文件（可查看 / 删除 / 导入）", 500, 326, 320, 24, C_TEXT2, DT_VCENTER | DT_SINGLELINE);
    fillRound(dc, 496, 424, 214, 30, 8, C_FIELD);
    drawTxtA(dc, g_sdDetail, 506, 426, 194, 26, C_TEXT2, DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX);
    fillRound(dc, 490, 456, 300, 30, 8, C_FIELD);
    drawTxtA(dc, "或直接填写本地文件路径（导入备用）", 496, 490, 300, 22, C_TEXT2, DT_SINGLELINE | DT_VCENTER);
    for (int i = 0; i < g_uiN; i++) paintUi(dc, &g_ui[i]);
    if (g_ovActive) {
        int ox = (W - 660) / 2, oy = (H - 500) / 2;
        if (ox < 0) ox = 0;
        if (oy < 0) oy = 0;
        ovPaint(dc, ox, oy);
    }
}

#define GUI_IP_DEFAULT "127.0.0.1"
static char g_guiIp[64] = GUI_IP_DEFAULT;
static double jnumof(JV *o, const char *k, double def) {
    JV *v = o ? jget(o, k) : 0; return (v && v->t == J_NUM) ? v->num : def;
}
static const char *jstrof(JV *o, const char *k) {
    JV *v = o ? jget(o, k) : 0; return (v && v->t == J_STR) ? v->s : "";
}
static JV *saveBody(JV *root) {
    JV *d = jget(root, "data"); if (!d) return 0;
    JV *inner = jget(d, "data"); return inner ? inner : d;
}
static void refreshSaves(void) {
    Ui *l = uiById(ID_SAVES); if (!l) return;
    char ip[64]; snprintf(ip, sizeof(ip), "%s", g_guiIp[0] ? g_guiIp : GUI_IP_DEFAULT);
    uiListClear(l);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSlots(ip);
    JV *j = jparseStr(r.body.p ? r.body.p : "");
    JV *arr = jget(j, "slots");
    if (arr && arr->t == J_ARR) {
        for (size_t i = 0; i < arr->n; i++) {
            const char *slot = jstrof(arr->items[i], "slot");
            if (!*slot) continue;
            Req qr; memset(&qr, 0, sizeof(qr)); qr.ip = xstrdup(ip);
            Resp lr = apiLoad(&qr, slot);
            JV *root = jparseStr(lr.body.p ? lr.body.p : "");
            JV *d = saveBody(root);
            double hp = jnumof(d, "hp", 0), happy = jnumof(d, "happy", 0), stv = jnumof(d, "stamina", 0);
            double cls = jnumof(d, "classNo", 1), sleep = jnumof(d, "sleepiness", 0);
            double water = jnumof(d, "water", 0);
            int coins = 0, items = 0;
            JV *bag = d ? jget(d, "bag") : 0;
            if (bag && bag->t == J_ARR) { items = (int)bag->n;
                for (size_t k = 0; k < bag->n; k++)
                    if (bag->items[k]->t == J_STR && strcmp(bag->items[k]->s, "coin") == 0) coins++; }
            char line[256], aux[512];
            snprintf(line, sizeof(line), "%s    生命 %3.0f · 开心 %3.0f · 体力 %3.0f · 第 %.0f 节",
                     slot, hp, happy, stv, cls);
            snprintf(aux, sizeof(aux),
                     "%s\n生命 %.0f · 开心 %.0f · 体力 %.0f · 困意 %.1f · 水杯 %.0f ml · 零钱 %d 枚 · 背包 %d 件\n第 %.0f 节课 · 保存于 %s",
                     slot, hp, happy, stv, sleep, water, coins, items, cls, jstrof(d, "savedAt"));
            uiListAdd(l, line, aux);
            jfree(root); bfree(&lr.body); free(qr.ip);
        }
    }
    jfree(j); bfree(&r.body);
    pthread_mutex_unlock(&g_apiMtx);
    if (l->nLines && l->sel < 0) l->sel = 0;
}
static void refreshSd(void) {
    Ui *l = uiById(ID_SDCARD); if (!l) return;
    char ip[64]; snprintf(ip, sizeof(ip), "%s", g_guiIp[0] ? g_guiIp : GUI_IP_DEFAULT);
    uiListClear(l);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSdList(ip);
    JV *j = jparseStr(r.body.p ? r.body.p : "");
    JV *arr = jget(j, "files");
    if (arr && arr->t == J_ARR) {
        for (size_t i = 0; i < arr->n; i++) {
            const char *nm = jstrof(arr->items[i], "name"); if (!*nm) continue;
            double sz = jnumof(arr->items[i], "size", 0);
            char line[256], aux[512];
            snprintf(line, sizeof(line), "%s    %.0f B", nm, sz);
            snprintf(aux, sizeof(aux), "%s\n大小 %.0f B · 保存在 saves/%s/sd_card/", nm, sz, ip);
            uiListAdd(l, line, aux);
        }
    }
    jfree(j); bfree(&r.body);
    pthread_mutex_unlock(&g_apiMtx);
    if (l->nLines && l->sel < 0) l->sel = 0;
}
static void updateDetails(void) {
    Ui *l = uiById(ID_SAVES);
    if (l && l->sel >= 0 && l->sel < l->nLines) snprintf(g_detail, sizeof(g_detail), "%s", l->aux[l->sel]);
    else snprintf(g_detail, sizeof(g_detail), "选中一个存档查看生命值等信息");
    l = uiById(ID_SDCARD);
    if (l && l->sel >= 0 && l->sel < l->nLines) snprintf(g_sdDetail, sizeof(g_sdDetail), "%s", l->aux[l->sel]);
    else snprintf(g_sdDetail, sizeof(g_sdDetail), "选中 SD 卡文件查看内容或删除");
}
static void setEditLock(void) {
    int en = !g_running;
    if (pEnableWindow) {
        if (g_editPort) pEnableWindow(g_editPort, en);
        if (g_editSpeed) pEnableWindow(g_editSpeed, en);
    } else {
        if (g_editPort) SendMessage(g_editPort, 0x000Au, (uint64_t)en, 0);
        if (g_editSpeed) SendMessage(g_editSpeed, 0x000Au, (uint64_t)en, 0);
    }
}
static void syncSettingsFromCfg(void) {
    Ui *ts[3];
    ts[0] = uiById(ID_T_AUDIO); ts[1] = uiById(ID_T_EXAM); ts[2] = uiById(ID_T_SPEED);
    int vs[3] = { g_cfg.audio ? 1 : 0, g_cfg.exam ? 1 : 0, g_cfg.hasSpeed ? 1 : 0 };
    for (int i = 0; i < 3; i++) if (ts[i]) {
        ts[i]->on = vs[i]; ts[i]->animTarget = vs[i]; ts[i]->anim = vs[i] ? 1.0 : 0.0;
    }
    char buf[64]; uint16_t wb[128];
    if (g_editPort) { snprintf(buf, sizeof(buf), "%d", g_cfg.port); toWide(buf, wb, 128); SetWindowText(g_editPort, wb); }
    if (g_editSpeed) { snprintf(buf, sizeof(buf), "%.3f", g_cfg.hasSpeed && g_cfg.speed > 0 ? g_cfg.speed : 1.0); toWide(buf, wb, 128); SetWindowText(g_editSpeed, wb); }
}
static void refreshStatus(void) {
    Ui *a = uiById(ID_START), *b = uiById(ID_STOP);
    if (a) a->enabled = !g_running;
    if (b) b->enabled = g_running;
    int en = !g_running;
    Ui *ts[3] = { uiById(ID_T_AUDIO), uiById(ID_T_EXAM), uiById(ID_T_SPEED) };
    for (int i = 0; i < 3; i++) if (ts[i]) {
        ts[i]->enabled = en;
        if (!en) ts[i]->hover = 0;
    }
    setEditLock();
    if (g_guiMain) InvalidateRect(g_guiMain, 0, 0);
}
static void refreshAll(void) {
    refreshSaves(); refreshSd(); updateDetails();
    refreshStatus();
}
static void guiStart(void) {
    if (g_running) { logLine("   ℹ️ 服务已经在运行，设置项已锁定"); return; }
    Config old = g_cfg;
    Config c; memset(&c, 0, sizeof(c));
    char buf[128];
    editGet(g_editPort, buf, sizeof(buf)); c.port = atoi(buf);
    if (c.port < 1 || c.port > 65535) c.port = 8000;
    Ui *t;
    if ((t = uiById(ID_T_AUDIO))) c.audio = t->on;
    if ((t = uiById(ID_T_EXAM))) c.exam = t->on;
    if ((t = uiById(ID_T_SPEED))) c.hasSpeed = t->on;
    editGet(g_editSpeed, buf, sizeof(buf)); c.speed = atof(buf);
    if (c.speed < 0.05) c.speed = 0.05;
    if (c.speed > 60.0) c.speed = 60.0;
    char msg[256]; snprintf(msg, sizeof(msg), "   ⚙️ 用面板设置启动：端口 %d · 配音 %s · 考试 %s · 加速 %s",
        c.port, c.audio ? "开" : "关", c.exam ? "开" : "关",
        c.hasSpeed ? "开" : "关（真实流速）"); logLine(msg);
    if (!startServerAuto(&c, 1)) { logLine("   ❌ 启动失败：端口均不可用"); return; }
    syncSettingsFromCfg();
    char eff[256];
    if (g_cfg.hasSpeed) snprintf(eff, sizeof(eff), "   ✅ 实际生效：端口 %d · 配音 %s · 考试 %s · 加速 %.3f 秒/分钟",
                                 g_cfg.port, g_cfg.audio ? "开" : "关", g_cfg.exam ? "开" : "关", g_cfg.speed);
    else snprintf(eff, sizeof(eff), "   ✅ 实际生效：端口 %d · 配音 %s · 考试 %s · 真实流速",
                  g_cfg.port, g_cfg.audio ? "开" : "关", g_cfg.exam ? "开" : "关");
    logLine(eff);
    logLine("   🔒 设置项已锁定；要改设置先点「停止服务」，改完再启动");
    int changed = (c.audio != old.audio || c.exam != old.exam || c.hasSpeed != old.hasSpeed ||
                   (c.hasSpeed && c.speed != old.speed) || c.port != old.port);
    if (changed) {
        char ob[256]; snprintf(ob, sizeof(ob),
            "   🌐 设置已变化：自动打开 http://localhost:%d/ 加载新设置（已开着的页面也会自动更新，无需手动刷新）", g_cfg.port);
        logLine(ob);
        openBrowser(g_cfg.port);
    }
    refreshStatus();
}
static void guiStop(void) {
    if (!g_running) { logLine("   ℹ️ 服务未运行"); return; }
    stopListen();
    logLine("🛑 服务已停止（来自控制面板）· 设置项已解锁，可修改后重新「启动服务」");
    refreshStatus();
}
static void listSelected(Ui *l, char *name, size_t cap) {
    name[0] = 0;
    if (!l || l->sel < 0 || l->sel >= l->nLines) return;
    const char *p = l->lines[l->sel]; size_t n = 0;
    while (p[n] && p[n] != ' ' && n + 1 < cap) { name[n] = p[n]; n++; }
    name[n] = 0;
}
static void sdSelected(char *name, size_t cap) { listSelected(uiById(ID_SDCARD), name, cap); }
static void saveSelected(char *slot, size_t cap) { listSelected(uiById(ID_SAVES), slot, cap); }

static void sdImportPath(const char *path, int fallback) {
    char base[256], buf[320], typed[4096];
    if (fallback) {
        editGet(g_editPath, typed, sizeof(typed));
        if (!typed[0]) { logLine("   ⚠️ 没选文件，也可在「或直接填写本地文件路径」框里粘贴完整路径"); return; }
        snprintf(g_dlgSel, sizeof(g_dlgSel), "%s", typed);
        path = g_dlgSel;
    }
    const char *p = path, *last = path;
    while (*p) { if (*p == '/' || *p == '\\') last = p + 1; p++; }
    snprintf(base, sizeof(base), "%.255s", last);
    if (!safeSdName(base)) { logLine("   ⚠️ 导入失败：只支持 .txt / .html 文件名，且只能含中文/字母/数字/_-"); return; }
    FILE *f = fopen(path, "rb");
    if (!f) { snprintf(buf, sizeof(buf), "   ⚠️ 导入失败：打不开 %.120s", path); logLine(buf); return; }
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); logLine("   ⚠️ 导入失败：无法读取文件大小"); return; }
    long sz = ftell(f); rewind(f);
    if (sz < 0 || sz > 8 * 1024 * 1024) { fclose(f); logLine("   ⚠️ 导入失败：文件超过 8 MB 或大小未知"); return; }
    char *content = (char *)malloc((size_t)sz + 1);
    if (!content) { fclose(f); return; }
    size_t got = fread(content, 1, (size_t)sz, f); fclose(f); content[got] = 0;
    JV *bb = jnew(J_OBJ); jset(bb, "name", jstr(base)); jset(bb, "content", jstr(content));
    char *js = jdumps(bb); jfree(bb); free(content);
    Req q; memset(&q, 0, sizeof(q)); q.ip = xstrdup(g_guiIp); q.body = js; q.bodyLen = strlen(js);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSdWrite(&q);
    pthread_mutex_unlock(&g_apiMtx);
    snprintf(buf, sizeof(buf), "   📥 导入 %s（%zu B）：%s", base, got, r.code == 200 ? "完成" : "失败");
    logLine(buf);
    bfree(&r.body); free(q.ip); free(js);
    refreshSd(); updateDetails();
    if (g_guiMain) InvalidateRect(g_guiMain, 0, 0);
}
static void sdImport(void) {
    char typed[4096], start[4096];
    editGet(g_editPath, typed, sizeof(typed));
    snprintf(start, sizeof(start), "%s", g_root ? g_root : ".");
    if (typed[0]) { char *sl = strrchr(typed, '/'); if (!sl) sl = strrchr(typed, '\\');
                    if (sl && sl != typed) { *sl = 0; snprintf(start, sizeof(start), "%s", typed); } }
    dlgOpen(start, ".txt|.html");
}

static void zipApplyPath(const char *path) {
    char buf[256];
    uint16_t wb[1024]; toWide(path, wb, 1024);
    if (g_editZip) SetWindowText(g_editZip, wb);
    pthread_mutex_lock(&g_apiMtx);
    int ok = setSavesZip(path, 1);
    pthread_mutex_unlock(&g_apiMtx);
    snprintf(buf, sizeof(buf), ok ? "   ☁️ 云存档已启用：外挂 .zip → %s" : "   ⚠️ 这个文件不是有效 .zip：%.160s", ok ? g_savesZip : path);
    logLine(buf); refreshAll();
}
static void zipPick(void) {
    char typed[4096], start[4096];
    editGet(g_editZip, typed, sizeof(typed));
    snprintf(start, sizeof(start), "%s", g_root ? g_root : ".");
    if (typed[0]) { char *sl = strrchr(typed, '/'); if (!sl) sl = strrchr(typed, '\\');
                    if (sl && sl != typed) { *sl = 0; snprintf(start, sizeof(start), "%s", typed); } }
    dlgOpen(start, ".zip");
}
static void onCommand(int id) {
    char buf[256], name[256], ip[64];
    switch (id) {
    case ID_START: guiStart(); break;
    case ID_STOP: guiStop(); break;
    case ID_BROWSER:
        snprintf(buf, sizeof(buf), "   🌐 打开浏览器：http://localhost:%d/", g_cfg.port); logLine(buf);
        openBrowser(g_cfg.port); break;
    case ID_REFRESH:
        editGet(g_editIp, ip, sizeof(ip)); if (!ip[0]) snprintf(ip, sizeof(ip), "%s", GUI_IP_DEFAULT);
        snprintf(g_guiIp, sizeof(g_guiIp), "%s", ip);
        logLine("   🔄 刷新存档与 SD 卡列表"); refreshAll(); break;
    case ID_SAVE_DEL: {
        saveSelected(name, sizeof(name)); if (!name[0]) { logLine("   ⚠️ 请先选中一个存档"); return; }
        pthread_mutex_lock(&g_apiMtx);
        Req q; memset(&q, 0, sizeof(q)); q.ip = xstrdup(g_guiIp);
        Resp r = apiDelete(&q, name);
        pthread_mutex_unlock(&g_apiMtx);
        snprintf(buf, sizeof(buf), "   🗑 删除存档 %.80s：%s", name, r.code == 200 ? "完成" : "失败");
        logLine(buf); bfree(&r.body); free(q.ip); refreshAll(); break; }
    case ID_SD_VIEW: {
        sdSelected(name, sizeof(name)); if (!name[0]) { logLine("   ⚠️ 请先选中一个 SD 卡文件"); return; }
        pthread_mutex_lock(&g_apiMtx);
        Resp r = apiSdRead(g_guiIp, name);
        JV *j = jparseStr(r.body.p ? r.body.p : "");
        const char *content = jstrof(j, "content");
        char line[LOG_LEN]; int shown = 0;
        snprintf(line, sizeof(line), "   📄 SD 卡文件 %.80s（%d B）：", name, (int)strlen(content)); logLine(line);
        for (const char *p = content; *p && shown < 6;) {
            size_t n = 0; char seg[LOG_LEN];
            while (p[n] && p[n] != '\n' && n + 3 < sizeof(seg)) { seg[n] = p[n]; n++; }
            seg[n] = 0; p += n; if (*p == '\n') p++;
            snprintf(line, sizeof(line), "      %.480s", seg); logLine(line); shown++;
        }
        jfree(j); bfree(&r.body);
        pthread_mutex_unlock(&g_apiMtx); break; }
    case ID_SD_DEL: {
        sdSelected(name, sizeof(name)); if (!name[0]) { logLine("   ⚠️ 请先选中一个 SD 卡文件"); return; }
        pthread_mutex_lock(&g_apiMtx);
        Resp r = apiSdDelete(g_guiIp, name);
        pthread_mutex_unlock(&g_apiMtx);
        snprintf(buf, sizeof(buf), "   🗑 删除 SD 卡文件 %.80s：%s", name, r.code == 200 ? "完成" : "失败");
        logLine(buf); bfree(&r.body); refreshSd(); updateDetails();
        if (g_guiMain) { InvalidateRect(g_guiMain, 0, 0); }
        break; }
    case ID_SD_IMPORT: g_pendingDlg = 2; break;
    case ID_ZIP_PICK: g_pendingDlg = 1; break;
    case ID_ZIP_APPLY: {
        char path[4096];
        editGet(g_editZip, path, sizeof(path));
        if (!path[0]) { logLine("   ⚠️ 请填写 .zip 存档文件完整路径"); return; }
        pthread_mutex_lock(&g_apiMtx);
        int ok = setSavesZip(path, 1);
        pthread_mutex_unlock(&g_apiMtx);
        snprintf(buf, sizeof(buf), ok ? "   ☁️ 云存档已启用：外挂 .zip → %s" : "   ⚠️ 存档 .zip 不可用（不是有效 zip 或无法创建）：%.100s",
                 ok ? g_savesZip : path);
        logLine(buf); refreshAll(); break; }
    case ID_ZIP_NONE:
        pthread_mutex_lock(&g_apiMtx);
        setSavesZip(NULL, 0);
        pthread_mutex_unlock(&g_apiMtx);
        logLine("   💾 云存档已禁用：页面走浏览器本地缓存（默认机制）");
        refreshAll(); break;
    case ID_LOG_CLEAR:
        pthread_mutex_lock(&g_logMtx); g_logCount = 0; g_logSeq++; pthread_mutex_unlock(&g_logMtx);
        if (g_guiMain) { InvalidateRect(g_guiMain, 0, 0); }
        break;
    case ID_T_AUDIO: case ID_T_EXAM: case ID_T_SPEED: {
        Ui *t = uiById(id);
        const char *nm = id == ID_T_AUDIO ? "配音" : (id == ID_T_EXAM ? "考试" : "测试加速");
        char m[256]; snprintf(m, sizeof(m),
            "   ⚙️ 设置项「%s」→ %s（点「启动服务」生效，之后刷新浏览器页面）",
            nm, (t && t->on) ? "开" : "关"); logLine(m); break; }
    case ID_SAVES:
    case ID_SDCARD:
        updateDetails(); if (g_guiMain) { InvalidateRect(g_guiMain, 0, 0); }
        break;
    default: break;
    }
}

static void buildUi(int64_t h) {
    snprintf(g_detail, sizeof(g_detail), "选中一个存档查看生命值等信息");
    snprintf(g_sdDetail, sizeof(g_sdDetail), "选中 SD 卡文件查看内容或删除");
    g_editPort  = makeEdit(h, 102, 124, 84, 24, "8000", 1);
    g_editSpeed = makeEdit(h, 258, 259, 64, 24, "1", 0);
    g_editIp    = makeEdit(h, 850, 113, 104, 20, GUI_IP_DEFAULT, 0);
    g_editPath  = makeEdit(h, 496, 460, 288, 24, "", 0);
    g_editZip   = makeEdit(h, 40, 424, 408, 26, g_savesZip ? g_savesZip : "", 0);
    addUi(K_TOGGLE, ID_T_AUDIO, 370, 166, 52, 30, 0, 0, 0);
    addUi(K_TOGGLE, ID_T_EXAM,  370, 212, 52, 30, 0, 0, 0);
    addUi(K_TOGGLE, ID_T_SPEED, 370, 256, 52, 30, 0, 0, 0);
    addUi(K_BTN, ID_START,   40, 314, 120, 40, "启动服务",   C_BLUE, 0);
    addUi(K_BTN, ID_STOP,   170, 314, 120, 40, "停止服务",   C_RED, 0);
    addUi(K_BTN, ID_BROWSER,300, 314, 120, 40, "打开浏览器", C_GREEN, 0);
    addUi(K_BTN, ID_REFRESH,   500, 294, 108, 28, "刷新",     C_BLUE, 0);
    addUi(K_BTN, ID_SAVE_DEL,  618, 294, 108, 28, "删除存档", C_RED, 0);
    addUi(K_BTN, ID_SD_VIEW,   720, 424, 100, 30, "查看内容", C_BLUE, 0);
    addUi(K_BTN, ID_SD_DEL,    828, 424, 100, 30, "删除文件", C_RED, 0);
    addUi(K_BTN, ID_SD_IMPORT, 800, 458, 128, 30, "导入文件…", C_BLUE, 0);
    addUi(K_BTN, ID_LOG_CLEAR, 852, 540, 108, 26, "清空日志", C_TEXT2, 0);
    addUi(K_BTN, ID_ZIP_PICK,  40, 458, 120, 32, "选择 .zip…",  C_BLUE,  0);
    addUi(K_BTN, ID_ZIP_APPLY, 170, 458, 120, 32, "启用 / 新建", C_GREEN, 0);
    addUi(K_BTN, ID_ZIP_NONE,  300, 458, 120, 32, "禁用云存档",  C_RED,   0);
    addUi(K_LIST, ID_SAVES,  496, 140, 464, 84, 0, 0, 22);
    addUi(K_LIST, ID_SDCARD, 496, 352, 464, 68, 0, 0, 22);
    addUi(K_LOG,  ID_LOG,     36, 570, 928, 110, 0, 0, 20);
    syncSettingsFromCfg();
    SetTimer(h, 2, 250, 0);
    refreshStatus();
    UpdateWindow(h);
}
static int g_downId = 0;
static int64_t mainProc(int64_t h, uint32_t m, uint64_t w, int64_t l) {
    if (m == WM_ERASEBKGND) return 1;
    if (m == WM_PAINT) {
        GuiPaint ps; int64_t dc = BeginPaint(h, &ps);
        GuiRect cr; GetClientRect(h, &cr);
        int W = cr.r - cr.l, H = cr.b - cr.t;
        int64_t mem = CreateCompatibleDC(dc);
        int64_t bm = CreateCompatibleBitmap(dc, W, H);
        int64_t old = SelectObject(mem, bm);
        paintAll(mem);
        BitBlt(dc, 0, 0, W, H, mem, 0, 0, 0x00cc0020u);
        gdiFrameEnd();
        SelectObject(mem, old);
        DeleteObject(bm); DeleteDC(mem);
        EndPaint(h, &ps); return 0;
    }
    if (m == WM_CREATE) { g_guiMain = h; return 0; }
    if (m == WM_COMMAND) { if (!g_ovActive) onCommand((int)(w & 0xffffu)); return 0; }
    if (m == WM_LBUTTONDOWN || m == WM_LBUTTONUP || m == 0x0200u   || m == WM_MOUSEWHEEL) {
        int mx = (int)(int16_t)(uint32_t)(l & 0xffffu);
        int my = (int)(int16_t)(uint32_t)((l >> 16) & 0xffffu);
        if (g_ovActive) {
            GuiRect cr; GetClientRect(h, &cr);
            int ox = ((cr.r - cr.l) - 660) / 2, oy = ((cr.b - cr.t) - 500) / 2;
            if (ox < 0) ox = 0;
            if (oy < 0) oy = 0;
            int code = ovHit(mx - ox, my - oy);
            if (m == WM_LBUTTONDOWN) { g_ovDown = code; return 0; }
            if (m == WM_LBUTTONUP) { if (code && code == g_ovDown) ovClick(code); g_ovDown = 0; InvalidateRect(h, 0, 0); return 0; }
            if (m == WM_MOUSEWHEEL) {
                int delta = (int)(int16_t)(uint32_t)((w >> 16) & 0xffffu);
                g_dlgScroll -= delta / 120;
                if (g_dlgScroll < 0) g_dlgScroll = 0;
                if (g_dlgScroll > g_dlgN - 1) g_dlgScroll = g_dlgN - 1;
                InvalidateRect(h, 0, 0); return 0;
            }
            return 0;
        }
        Ui *c = (m == WM_MOUSEWHEEL) ? uiById(ID_SDCARD) : hitUi(mx, my);
        if (m == WM_LBUTTONDOWN) {
            g_downId = c ? c->id : 0;
            if (c) { c->pressed = 1; InvalidateRect(h, 0, 0); }
            return 0;
        }
        if (m == 0x0200u) {
            int changed = 0;
            for (int i = 0; i < g_uiN; i++) {
                int hv = (c == &g_ui[i]) ? 1 : 0;
                if (g_ui[i].hover != hv) { g_ui[i].hover = hv; changed = 1; }
            }
            if (changed) InvalidateRect(h, 0, 0);
            return 0;
        }
        if (m == WM_MOUSEWHEEL && c) {
            int delta = (int)(int16_t)(uint32_t)((w >> 16) & 0xffffu);
            if (c->nLines) {
                c->scroll -= delta / 120;
                if (c->scroll < 0) c->scroll = 0;
                if (c->scroll > c->nLines - 1) c->scroll = c->nLines - 1;
                InvalidateRect(h, 0, 0);
            }
            return 0;
        }

        for (int i = 0; i < g_uiN; i++) g_ui[i].pressed = 0;
        if (c && g_downId == c->id) {
            if (c->kind == K_BTN) {
                if (c->enabled) SendMessage(h, WM_COMMAND, (uint64_t)c->id, 0);
            } else if (c->kind == K_TOGGLE) {
                if (!c->enabled) {
                    logLine("   🔒 服务运行中，设置项已锁定；先点「停止服务」再修改");
                } else {
                    c->on = !c->on; c->animTarget = c->on ? 1 : 0;
                    SetTimer(h, 1, 16, 0);
                    SendMessage(h, WM_COMMAND, (uint64_t)c->id, 0);
                }
            } else if (c->kind == K_LIST) {
                int idx = c->scroll + (my - c->y) / c->rowH;
                if (idx >= 0 && idx < c->nLines) { c->sel = idx; SendMessage(h, WM_COMMAND, (uint64_t)c->id, 0); }
            }
        }
        g_downId = 0; InvalidateRect(h, 0, 0); return 0;
    }
    if (m == WM_TIMER) {
        static unsigned long lastSeq = 0;
        static int lastRun = -1, lastPort = -1, lastAudio = -1, lastExam = -1, lastSpeedOn = -1;
        static double lastSpeed = -1;
        if (w == 1) {
            int moving = 0;
            for (int i = 0; i < g_uiN; i++) {
                Ui *c = &g_ui[i]; if (c->kind != K_TOGGLE) continue;
                double step = 0.14;
                if (c->anim < c->animTarget) { c->anim += step; if (c->anim > c->animTarget) c->anim = c->animTarget; }
                else if (c->anim > c->animTarget) { c->anim -= step; if (c->anim < c->animTarget) c->anim = c->animTarget; }
                if (c->anim != c->animTarget) moving = 1;
            }
            InvalidateRect(h, 0, 0);
            if (!moving) KillTimer(h, 1);
            return 0;
        }
        if (w == 2) {
            unsigned long seq;
            pthread_mutex_lock(&g_logMtx); seq = g_logSeq; pthread_mutex_unlock(&g_logMtx);
            if (seq != lastSeq) { lastSeq = seq; InvalidateRect(h, 0, 0); }
            if (lastRun != (int)g_running || lastPort != g_cfg.port || lastAudio != g_cfg.audio ||
                lastExam != g_cfg.exam || lastSpeedOn != g_cfg.hasSpeed || lastSpeed != g_cfg.speed) {
                lastRun = (int)g_running; lastPort = g_cfg.port;
                lastAudio = g_cfg.audio; lastExam = g_cfg.exam;
                lastSpeedOn = g_cfg.hasSpeed; lastSpeed = g_cfg.speed;
                syncSettingsFromCfg(); refreshStatus();
            }
            return 0;
        }
        return 0;
    }
    if (m == WM_DESTROY) { PostQuitMessage(0); return 0; }
    return DefWindowProc(h, m, w, l);
}

extern void __nt2sysv(void);
static void *wndTrampoline(void) {
    void *p;
    __asm__(".section .text.trampoline\n\t"
            "183:\n\t"
            "mov\t%1,%%eax\n\t"
            "jmp\t__nt2sysv\n\t"
            ".previous\n\t"
            "mov\t$183b,%k0"
            : "=r"(p) : "i"(mainProc));
    return p;
}
static void hideConsole(void) {
    int64_t cw = GetConsoleWindow();
    if (cw) { ShowWindow(cw, 0); FreeConsole(); }
}

static int guiRun(int port) {
    uint16_t cls[64], title[128], cap[128], text[512];
    hideConsole(); initGdi();
    toWide("PotatoEnglishClassGui", cls, 64);
    toWide("舟土豆的英语课 · 启动器", title, 128);
    toWide("舟土豆的英语课", cap, 128);
    toWide("控制面板创建失败，服务仍在运行（可用 --cli 查看日志）", text, 512);
    int64_t inst = GetModuleHandle(0);
    GuiWndClass wc; memset(&wc, 0, sizeof(wc));
    wc.style = 0x0002 | 0x0001;
    wc.lpfnWndProc = (int64_t)(uintptr_t)wndTrampoline();
    wc.hCursor = LoadCursor(0, (const uint16_t *)(uintptr_t)32512);
    wc.hbrBackground = 0;
    wc.hInstance = inst; wc.lpszClassName = cls;
    uint16_t atom = RegisterClass(&wc);
    if (!atom) {
        logLine("   ⚠️ Win32 窗口类注册失败，服务继续运行");
        MessageBox(0, text, cap, 0x00000040u);
        for (;;) usleep(200000);
    }
    int64_t hWnd = CreateWindowEx(0, cls, title,
        WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN,
        (int)0x80000000u, (int)0x80000000u, 1016, 740, 0, 0, inst, 0);
    if (!hWnd) {
        logLine("   ⚠️ Win32 窗口创建失败，服务继续运行");
        MessageBox(0, text, cap, 0x00000040u);
        for (;;) usleep(200000);
    }
    ShowWindow(hWnd, 5); UpdateWindow(hWnd);

    g_guiMain = hWnd;
    buildUi(hWnd);
    refreshAll();
    openBrowser(port);
    logLine("   🪟 控制面板已显示，进入消息循环");
    GuiMsg msg;
    int errStreak = 0;

    for (;;) {
        int rc = GetMessage(&msg, 0, 0, 0);
        if (rc > 0) {
            TranslateMessage(&msg); DispatchMessage(&msg); errStreak = 0;

            if (g_pendingDlg) {
                int t = g_pendingDlg; g_pendingDlg = 0;
                if (t == 1) zipPick();
                else if (t == 2) sdImport();
            }
            if (g_pendingApply) {
                int t = g_pendingApply; g_pendingApply = 0;
                if (t == 1) zipApplyPath(g_dlgSel);
                else if (t == 2) sdImportPath(g_dlgSel, 0);
                else if (t == 3) sdImportPath(g_dlgSel, 1);
            }
            continue;
        }
        if (rc == 0) break;

        errStreak++;
        usleep(errStreak < 20 ? 100000 : 500000);
    }
    logLine("   🪟 控制面板已关闭");
    return 1;
}
#endif
#endif

static int isWindows(void) {
    const char *v;
    if ((v = getenv("OS")) && strcmp(v, "Windows_NT") == 0) return 1;
    if ((v = getenv("WINDIR")) && *v) return 1;
    if ((v = getenv("SystemRoot")) && *v) return 1;
    if ((v = getenv("COMSPEC")) && *v) { char low[512]; size_t i = 0;
        for (; v[i] && i + 1 < sizeof(low); i++) low[i] = (char)tolower((unsigned char)v[i]);
        low[i] = 0; if (strstr(low, "cmd.exe")) return 1; }
#if defined(_WIN32)
    return 1;
#else
    return 0;
#endif
}
static void openBrowser(int port) {
#ifdef __COSMOCC__
    if (pShellExecuteW) {
        char url[128]; snprintf(url, sizeof(url), "http://localhost:%d/", port);
        uint16_t wurl[256], wopen[16]; toWide(url, wurl, 256); toWide("open", wopen, 16);
        if ((int64_t)pShellExecuteW(0, wopen, wurl, 0, 0, 5) > 32) return;
    }
#endif
    char cmd[512];
    snprintf(cmd, sizeof(cmd), "rundll32.exe url.dll,FileProtocolHandler http://localhost:%d/", port);
    if (system(cmd) == 0) return;
    snprintf(cmd, sizeof(cmd), "explorer.exe http://localhost:%d/", port);
    if (system(cmd) == 0) return;
    snprintf(cmd, sizeof(cmd), "cmd.exe /c start \"\" http://localhost:%d/", port);
    { int rc = system(cmd); (void)rc; }
}

static char g_cliIp[64] = "127.0.0.1";
static char *cliTrim(char *p) {
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
    size_t n = strlen(p);
    while (n && (p[n - 1] == ' ' || p[n - 1] == '\t' || p[n - 1] == '\r' || p[n - 1] == '\n')) p[--n] = 0;
    return p;
}
static void cliResp(Resp *r) {
    printf("[%d] %s\n", r->code, r->body.p ? r->body.p : "");
    bfree(&r->body);
}
static void cliStatus(void) {
    printf("服务      : %s  端口 %d  http://localhost:%d/\n", g_running ? "运行中" : "已停止", g_cfg.port, g_cfg.port);
    printf("配音/考试 : %s / %s\n", g_cfg.audio ? "开" : "关", g_cfg.exam ? "开" : "关");
    printf("测试加速  : %s (%.2f 秒/游戏分钟)\n", g_cfg.hasSpeed ? "开" : "关（真实流速）", g_cfg.speed);
    printf("云存档    : %s\n", savesEnabled() ? g_savesZip : "禁用（页面走浏览器本地缓存）");
    printf("客户端 IP : %s\n", g_cliIp);
}
static void cliStart(void) {
    if (g_running) { printf("服务已经在运行（端口 %d）\n", g_cfg.port); return; }
    Config c = g_cfg;
    if (!startServerAuto(&c, 1)) { printf("启动失败：端口均不可用\n"); return; }
    logLine("   ⚙️ 用 CLI 参数启动服务");
    printf("已启动，端口 %d\n", c.port);
}
static void cliStop(void) {
    if (!g_running) { printf("服务未运行\n"); return; }
    stopListen();
    logLine("🛑 服务已停止（来自 CLI）");
    printf("已停止\n");
}
static void cliSlots(void) {
    if (!savesEnabled()) { printf("云存档未启用\n"); return; }
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSlots(g_cliIp);
    pthread_mutex_unlock(&g_apiMtx);
    JV *j = jparseStr(r.body.p ? r.body.p : ""); JV *arr = jget(j, "slots");
    if (!arr || arr->t != J_ARR || arr->n == 0) printf("（无存档）\n");
    for (size_t i = 0; arr && i < arr->n; i++) {
        const char *slot = jgets(arr->items[i], "slot");
        Req q; memset(&q, 0, sizeof(q)); q.ip = xstrdup(g_cliIp);
        pthread_mutex_lock(&g_apiMtx);
        Resp lr = apiLoad(&q, slot);
        pthread_mutex_unlock(&g_apiMtx);
        JV *root = jparseStr(lr.body.p ? lr.body.p : ""), *wrap = jget(root, "data"), *d = jget(wrap, "data");
        JV *hp = jget(d, "hp"), *ha = jget(d, "happy"), *st = jget(d, "stamina"), *cn = jget(d, "classNo");
        printf("  %-20s 生命 %.0f · 开心 %.0f · 体力 %.0f · 第 %.0f 节\n", slot,
               hp && hp->t == J_NUM ? hp->num : 0, ha && ha->t == J_NUM ? ha->num : 0,
               st && st->t == J_NUM ? st->num : 0, cn && cn->t == J_NUM ? cn->num : 1);
        jfree(root); bfree(&lr.body); free(q.ip);
    }
    jfree(j); bfree(&r.body);
}
static void cliSlot(const char *name) {
    if (!name || !*name) { printf("用法：slot <存档名>\n"); return; }
    Req q; memset(&q, 0, sizeof(q)); q.ip = xstrdup(g_cliIp);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiLoad(&q, name);
    pthread_mutex_unlock(&g_apiMtx);
    cliResp(&r); free(q.ip);
}
static void cliDelSlot(const char *name) {
    if (!name || !*name) { printf("用法：delslot <存档名>\n"); return; }
    Req q; memset(&q, 0, sizeof(q)); q.ip = xstrdup(g_cliIp);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiDelete(&q, name);
    pthread_mutex_unlock(&g_apiMtx);
    cliResp(&r); free(q.ip);
}
static void cliSdList(void) {
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSdList(g_cliIp);
    pthread_mutex_unlock(&g_apiMtx);
    JV *j = jparseStr(r.body.p ? r.body.p : ""), *arr = jget(j, "files");
    double used = 0, cap = 0; JV *u = jget(j, "used"), *c = jget(j, "cap");
    if (u && u->t == J_NUM) used = u->num;
    if (c && c->t == J_NUM) cap = c->num;
    printf("SD 卡 %.0f / %.0f B\n", used, cap);
    if (!arr || arr->t != J_ARR || arr->n == 0) printf("（空）\n");
    for (size_t i = 0; arr && i < arr->n; i++) {
        JV *sz = jget(arr->items[i], "size");
        printf("  %-30s %.0f B\n", jgets(arr->items[i], "name"), sz && sz->t == J_NUM ? sz->num : 0);
    }
    jfree(j); bfree(&r.body);
}
static void cliSdRead(const char *name) {
    if (!name || !*name) { printf("用法：sd read <文件名>\n"); return; }
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSdRead(g_cliIp, name);
    pthread_mutex_unlock(&g_apiMtx);
    JV *j = jparseStr(r.body.p ? r.body.p : "");
    printf("%s\n", jgets(j, "content"));
    jfree(j); bfree(&r.body);
}
static void cliSdWrite(const char *name, const char *content) {
    if (!name || !*name) { printf("用法：sd write <文件名> <内容>\n"); return; }
    JV *b = jnew(J_OBJ); jset(b, "name", jstr(name)); jset(b, "content", jstr(content ? content : ""));
    char *js = jdumps(b); jfree(b);
    Req q; memset(&q, 0, sizeof(q)); q.ip = xstrdup(g_cliIp); q.body = js; q.bodyLen = strlen(js);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSdWrite(&q);
    pthread_mutex_unlock(&g_apiMtx);
    cliResp(&r); free(js); free(q.ip);
}
static void cliSdDelete(const char *name) {
    if (!name || !*name) { printf("用法：sd del <文件名>\n"); return; }
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSdDelete(g_cliIp, name);
    pthread_mutex_unlock(&g_apiMtx);
    cliResp(&r);
}
static void cliSdImport(const char *path) {
    char base[256];
    if (!path || !*path) { printf("用法：sd import <本地文件路径>\n"); return; }
    const char *p = path, *last = path;
    while (*p) { if (*p == '/' || *p == '\\') last = p + 1; p++; }
    snprintf(base, sizeof(base), "%.255s", last);
    if (!safeSdName(base)) { printf("导入失败：只支持 .txt / .html 文件名\n"); return; }
    FILE *f = fopen(path, "rb");
    if (!f) { printf("导入失败：打不开 %s\n", path); return; }
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); printf("导入失败：无法读取文件大小\n"); return; }
    long sz = ftell(f); rewind(f);
    if (sz < 0 || sz > 8 * 1024 * 1024) { fclose(f); printf("导入失败：文件超过 8 MB 或大小未知\n"); return; }
    char *content = (char *)malloc((size_t)sz + 1);
    if (!content) { fclose(f); return; }
    size_t got = fread(content, 1, (size_t)sz, f); fclose(f); content[got] = 0;
    JV *b = jnew(J_OBJ); jset(b, "name", jstr(base)); jset(b, "content", jstr(content));
    char *js = jdumps(b); jfree(b); free(content);
    Req q; memset(&q, 0, sizeof(q)); q.ip = xstrdup(g_cliIp); q.body = js; q.bodyLen = strlen(js);
    pthread_mutex_lock(&g_apiMtx);
    Resp r = apiSdWrite(&q);
    pthread_mutex_unlock(&g_apiMtx);
    printf("导入 %s（%zu B）：%s\n", base, got, r.code == 200 ? "完成" : "失败");
    bfree(&r.body); free(js); free(q.ip);
}
static void cliLog(int n) {
    if (n < 1) n = 12;
    if (n > LOG_MAX) n = LOG_MAX;
    int total, start;
    pthread_mutex_lock(&g_logMtx);
    total = g_logCount; start = total > n ? total - n : 0;
    for (int i = start; i < total; i++) printf("%s\n", g_logBuf[i % LOG_MAX]);
    pthread_mutex_unlock(&g_logMtx);
}
static void cliHelp(void) {
    printf("status                     查看服务/参数/云存档状态\n");
    printf("start | stop | restart     启动 / 停止 / 重启服务\n");
    printf("port <N>                   端口（下次启动生效）\n");
    printf("audio on|off               配音开关（下次启动生效）\n");
    printf("exam on|off                考试开关（下次启动生效）\n");
    printf("speed on|off|<秒>          测试加速开关或秒/游戏分钟（下次启动生效）\n");
    printf("open                       打开浏览器\n");
    printf("saves <路径.zip>|off       启用/新建外挂 .zip 存档，或禁用云存档\n");
    printf("ip <地址>                  切换查看的客户端 IP\n");
    printf("slots                      存档列表（生命/开心/体力/节次）\n");
    printf("slot <存档名>              查看存档完整内容\n");
    printf("delslot <存档名>           删除存档\n");
    printf("sd list                    SD 卡文件列表\n");
    printf("sd read <文件名>           查看 SD 卡文件内容\n");
    printf("sd write <文件名> <内容>   写 SD 卡文件\n");
    printf("sd del <文件名>            删除 SD 卡文件\n");
    printf("sd import <本地路径>       从本地文件导入 SD 卡\n");
    printf("log [行数]                 最近日志（默认 12 行）\n");
    printf("clear                      清空日志缓冲\n");
    printf("help | quit                帮助 / 停止服务并退出\n");
}
static int cliRun(void) {
    char line[8192];
    printf("舟土豆的英语课 · CLI 控制台（输入 help 查看命令）\n");
    for (;;) {
        printf("> "); fflush(stdout);
        if (!fgets(line, sizeof(line), stdin)) return 0;
        char *p = cliTrim(line), *sp = strchr(p, ' ');
        char *rest = sp ? cliTrim(sp + 1) : (char *)"";
        if (sp) *sp = 0;
        if (!*p) continue;
        if (!strcmp(p, "help") || !strcmp(p, "?")) cliHelp();
        else if (!strcmp(p, "status")) cliStatus();
        else if (!strcmp(p, "start")) cliStart();
        else if (!strcmp(p, "stop")) cliStop();
        else if (!strcmp(p, "restart")) { cliStop(); cliStart(); }
        else if (!strcmp(p, "open")) { openBrowser(g_cfg.port); printf("已请求打开浏览器\n"); }
        else if (!strcmp(p, "port")) { int v = atoi(rest); if (v > 0 && v <= 65535) { g_cfg.port = v; printf("端口设为 %d（下次启动生效）\n", v); } else printf("端口范围 1-65535\n"); }
        else if (!strcmp(p, "audio")) { g_cfg.audio = !strcmp(rest, "on"); printf("配音 %s（下次启动生效）\n", g_cfg.audio ? "开" : "关"); }
        else if (!strcmp(p, "exam")) { g_cfg.exam = !strcmp(rest, "on"); printf("考试 %s（下次启动生效）\n", g_cfg.exam ? "开" : "关"); }
        else if (!strcmp(p, "speed")) {
            if (!strcmp(rest, "on")) g_cfg.hasSpeed = 1;
            else if (!strcmp(rest, "off")) g_cfg.hasSpeed = 0;
            else { double v = atof(rest); if (v > 0) { if (v < 0.05) v = 0.05; if (v > 60.0) v = 60.0; g_cfg.speed = v; g_cfg.hasSpeed = 1; } }
            printf("加速 %s (%.2f 秒/游戏分钟，下次启动生效)\n", g_cfg.hasSpeed ? "开" : "关", g_cfg.speed);
        }
        else if (!strcmp(p, "saves")) {
            if (!strcmp(rest, "off") || !strcmp(rest, "none")) { free(g_savesZip); g_savesZip = NULL; printf("云存档已禁用，页面走浏览器本地缓存\n"); }
            else if (*rest) { int ok = setSavesZip(rest, 1); printf(ok ? "云存档已启用：%s\n" : "存档 .zip 不可用：%s\n", ok ? g_savesZip : rest); }
            else printf("用法：saves <路径.zip>|off\n");
        }
        else if (!strcmp(p, "ip")) { if (*rest) { snprintf(g_cliIp, sizeof(g_cliIp), "%s", rest); printf("客户端 IP 设为 %s\n", g_cliIp); } else printf("当前 IP %s\n", g_cliIp); }
        else if (!strcmp(p, "slots")) cliSlots();
        else if (!strcmp(p, "slot")) cliSlot(rest);
        else if (!strcmp(p, "delslot")) cliDelSlot(rest);
        else if (!strcmp(p, "sd")) {
            char *sub = rest, *sp2 = strchr(sub, ' '); char *arg = sp2 ? cliTrim(sp2 + 1) : (char *)"";
            if (sp2) *sp2 = 0;
            if (!strcmp(sub, "list")) cliSdList();
            else if (!strcmp(sub, "read")) cliSdRead(arg);
            else if (!strcmp(sub, "del") || !strcmp(sub, "delete")) cliSdDelete(arg);
            else if (!strcmp(sub, "write")) {
                char *a2 = arg, *sp3 = strchr(a2, ' '); char *content = sp3 ? cliTrim(sp3 + 1) : (char *)"";
                if (sp3) *sp3 = 0;
                cliSdWrite(a2, content);
            }
            else if (!strcmp(sub, "import")) cliSdImport(arg);
            else printf("用法：sd list|read|write|del|import\n");
        }
        else if (!strcmp(p, "log")) cliLog(atoi(rest));
        else if (!strcmp(p, "clear")) { pthread_mutex_lock(&g_logMtx); g_logCount = 0; g_logSeq++; pthread_mutex_unlock(&g_logMtx); printf("日志缓冲已清空\n"); }
        else if (!strcmp(p, "quit") || !strcmp(p, "exit")) { cliStop(); return 1; }
        else printf("未知命令：%s（输入 help）\n", p);
    }
}

int main(int argc, char **argv) {
    initCrc();
    g_root = rootDir(argc > 0 ? argv[0] : 0);
    Config c; memset(&c, 0, sizeof(c)); c.port = 8000; int cli = 0;
    for (int i = 1; i < argc; i++) {
        const char *a = argv[i];
        if (strcmp(a, "--cli") == 0) { cli = 1; if (i + 1 < argc && argv[i + 1][0] != '-') { int p = atoi(argv[++i]); c.port = p < 1 ? 1 : (p > 65535 ? 65535 : p); } }
        else if (strcmp(a, "--audio") == 0) c.audio = 1;
        else if (strcmp(a, "--exam") == 0) c.exam = 1;
        else if ((strcmp(a, "--saves") == 0 || strcmp(a, "--zip") == 0) && i + 1 < argc) {
            const char *zp = argv[++i];
            if (setSavesZip(zp, 1)) { Buf lg; binit(&lg); bfmt(&lg, "   ☁️ 云存档已启用：外挂 .zip → %s", g_savesZip); logLine(lg.p); bfree(&lg); }
            else { Buf lg; binit(&lg); bfmt(&lg, "   ⚠️ 存档 .zip 不可用：%s（云存档保持禁用）", zp); logLine(lg.p); bfree(&lg); }
        }
        else if (strcmp(a, "--speed") == 0 && i + 1 < argc) {
            double s = atof(argv[++i]);
            if (s < 0.05) s = 0.05;
            if (s > 60.0) s = 60.0;
            c.hasSpeed = 1; c.speed = s;
        }
    }
    if (!g_savesZip) {
        const char *e = getenv("YDC_SAVES");
        if (e && *e && setSavesZip(e, 1)) {
            Buf lg; binit(&lg); bfmt(&lg, "   ☁️ 云存档已启用（YDC_SAVES）：%s", g_savesZip); logLine(lg.p); bfree(&lg);
        }
    }
    if (!savesEnabled()) logLine("   💾 未选择 .zip 存档文件：云存档已禁用，页面走浏览器本地缓存（默认机制）");
    if (!startServerAuto(&c, 1)) {
        logLine("   ❌ 所有候选端口都被占用，无法启动服务，仍进入管理控制台");
        c.port = 0;
    }
    if (isWindows() && !cli) {
#ifdef __COSMOCC__
        guiRun(c.port);
#else
        openBrowser(c.port);
        if (cliRun()) return 0;
#endif
    } else {
        if (cliRun()) return 0;
    }
    for (;;) usleep(200000);
}
