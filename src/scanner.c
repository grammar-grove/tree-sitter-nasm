// Tokens that depend on what follows them. The scanner keeps no state.

#include "tree_sitter/parser.h"

#include <stdbool.h>
#include <string.h>

enum TokenType {
    LISTING_ADDRESS,
    MACHINE_CODE,
    CODE_ADDRESS,
    SIZE_MACRO,
    PTR,
    SENTINEL,
};

static bool is_hex(int32_t c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }

static bool is_blank(int32_t c) { return c == ' ' || c == '\t'; }

static bool is_end(TSLexer *lexer) { return lexer->eof(lexer) || lexer->lookahead == '\r' || lexer->lookahead == '\n'; }

static void advance(TSLexer *lexer) { lexer->advance(lexer, false); }

// Consumes one byte of machine code, two hexadecimal digits standing alone.
static bool scan_byte(TSLexer *lexer) {
    for (int i = 0; i < 2; i++) {
        if (!is_hex(lexer->lookahead)) {
            return false;
        }
        advance(lexer);
    }
    return is_blank(lexer->lookahead) || is_end(lexer);
}

// The bytes column: bytes one blank apart. A wider gap starts the instruction.
static bool scan_machine_code(TSLexer *lexer) {
    if (!scan_byte(lexer)) {
        return false;
    }
    lexer->mark_end(lexer);
    while (lexer->lookahead == ' ') {
        advance(lexer);
        if (!scan_byte(lexer)) {
            break;
        }
        lexer->mark_end(lexer);
    }
    return true;
}

// After an address that starts with a letter, such as `add:`, only a bytes column tells it from a label: that column
// is followed by a tab or by at least two spaces.
static bool bytes_column_follows(TSLexer *lexer) {
    while (is_blank(lexer->lookahead)) {
        advance(lexer);
    }
    while (scan_byte(lexer)) {
        if (is_end(lexer) || lexer->lookahead == '\t') {
            return true;
        }
        advance(lexer);
        if (is_blank(lexer->lookahead) || is_end(lexer)) {
            return true;
        }
    }
    return false;
}

// Whether the rest of the line, from a `<`, ends with `>` before any comment.
static bool annotation_follows(TSLexer *lexer) {
    int32_t last = 0;
    while (!is_end(lexer) && lexer->lookahead != ';' && lexer->lookahead != '#') {
        if (!is_blank(lexer->lookahead)) {
            last = lexer->lookahead;
        }
        advance(lexer);
    }
    return last == '>';
}

static bool is_name_start(int32_t c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'; }

static bool is_name(int32_t c) { return is_name_start(c) || (c >= '0' && c <= '9'); }

// The assembler's own words that may stand before a `[`; the grammar reads those.
static bool is_keyword(const char *name) {
    static const char *const keywords[] = {"abs",   "byte",    "dword",   "far",     "fword",   "mmword", "near",
                                           "nosplit", "oword", "ptr",     "qword",   "rel",     "short",  "strict",
                                           "tbyte", "to",      "tword",   "word",    "xmmword", "ymmword", "yword",
                                           "zmmword", "zword"};
    for (size_t i = 0; i < sizeof(keywords) / sizeof(keywords[0]); i++) {
        if (strcmp(name, keywords[i]) == 0) {
            return true;
        }
    }
    return false;
}

// A size a macro names, as in `XMM_DWORD [esi]`: a name before `[` that has a capital, or x264's `pixel`. A lowercase
// name is left alone, so that `label add [ebx], 1` stays a label and its instruction. A name of hexadecimal digits may
// instead be a branch target such as `a0 <main+0x10>`.
static bool scan_name(TSLexer *lexer, const bool *valid_symbols) {
    char lower[8] = {0};
    size_t length = 0;
    bool capital = false;
    bool hex = true;
    while (is_name(lexer->lookahead)) {
        int32_t c = lexer->lookahead;
        capital = capital || (c >= 'A' && c <= 'Z');
        hex = hex && is_hex(c);
        if (length < sizeof(lower) - 1) {
            lower[length] = (char)(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
        }
        length++;
        advance(lexer);
    }
    lexer->mark_end(lexer);
    while (is_blank(lexer->lookahead)) {
        advance(lexer);
    }
    bool short_name = length < sizeof(lower);
    // `dword ptr [rax]` and `qword ptr fs:0x28`, where `ptr` is not the name of a symbol.
    if (valid_symbols[PTR] && strcmp(lower, "ptr") == 0 && short_name) {
        lexer->result_symbol = PTR;
        if (lexer->lookahead == '[') {
            return true;
        }
        while (is_name(lexer->lookahead)) {
            advance(lexer);
        }
        return lexer->lookahead == ':';
    }
    if (valid_symbols[SIZE_MACRO] && lexer->lookahead == '[') {
        lexer->result_symbol = SIZE_MACRO;
        return !(short_name && is_keyword(lower)) && (capital || (short_name && strcmp(lower, "pixel") == 0));
    }
    if (valid_symbols[CODE_ADDRESS] && hex && lexer->lookahead == '<') {
        lexer->result_symbol = CODE_ADDRESS;
        return annotation_follows(lexer);
    }
    return false;
}

void *tree_sitter_nasm_external_scanner_create(void) { return NULL; }

void tree_sitter_nasm_external_scanner_destroy(void *payload) {}

unsigned tree_sitter_nasm_external_scanner_serialize(void *payload, char *buffer) { return 0; }

void tree_sitter_nasm_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {}

bool tree_sitter_nasm_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
    if (valid_symbols[SENTINEL]) {
        return false;
    }
    // Newlines separate lines and are left to the parser.
    while (is_blank(lexer->lookahead)) {
        lexer->advance(lexer, true);
    }
    if ((valid_symbols[SIZE_MACRO] || valid_symbols[PTR]) && is_name_start(lexer->lookahead)) {
        return scan_name(lexer, valid_symbols);
    }
    if (!is_hex(lexer->lookahead)) {
        return false;
    }
    if (valid_symbols[MACHINE_CODE]) {
        lexer->result_symbol = MACHINE_CODE;
        return scan_machine_code(lexer);
    }
    if (!valid_symbols[LISTING_ADDRESS] && !valid_symbols[CODE_ADDRESS]) {
        return false;
    }
    bool starts_with_digit = lexer->lookahead <= '9';
    while (is_hex(lexer->lookahead)) {
        advance(lexer);
    }
    // `0x100004383 <symbol>`, as llvm-objdump writes a target.
    if (valid_symbols[CODE_ADDRESS] && lexer->lookahead == 'x') {
        advance(lexer);
        while (is_hex(lexer->lookahead)) {
            advance(lexer);
        }
    }
    lexer->mark_end(lexer);
    if (valid_symbols[LISTING_ADDRESS] && lexer->lookahead == ':') {
        advance(lexer);
        lexer->result_symbol = LISTING_ADDRESS;
        return starts_with_digit || bytes_column_follows(lexer);
    }
    if (!is_blank(lexer->lookahead)) {
        return false;
    }
    while (is_blank(lexer->lookahead)) {
        advance(lexer);
    }
    if (lexer->lookahead != '<') {
        return false;
    }
    // `0000000000001139 <main>:` starts a line; `1030 <puts@plt>` is an operand.
    if (valid_symbols[LISTING_ADDRESS]) {
        lexer->result_symbol = LISTING_ADDRESS;
        return true;
    }
    lexer->result_symbol = CODE_ADDRESS;
    return annotation_follows(lexer);
}
