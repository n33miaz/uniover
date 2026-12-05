# Lê o C# o bastante para separar código de comentário, texto e diretiva (marca de comentário dentro de texto
# não abre comentário). Cada "namespace" que sobra no código precisa começar a linha, com o nome inteiro nela,
# seguido de ";" ou "{" (que podem vir depois); senão sai como erro, em vez de passar calado ou lido pela metade.
# Saída: "N <nome>" por declaração e "E <arquivo>:<linha>: <motivo>" por problema.
function fail(line, why) { print "E " file ":" line ": " why }
function push(kind) { top++; mode[top] = kind; depth[top] = 0; format[top] = 0 }
function run(text, from, ch,    n) { n = 0; while (substr(text, from + n, 1) == ch) n++; return n }

function begin_file() { file = FILENAME; top = 1; mode[1] = "code"; comment = 0; conditional = 0; count = 0; unreadable = 0 }

function scan(text,    i, len, c, d, j, at, dollars, quotes, out, kind) {
  len = length(text)
  out = ""
  i = 1
  # Trecho de #if que não compila é pulado sem ler comentário nem texto: se um deles atravessa a diretiva,
  # não dá para saber o que é código.
  if (conditional > 0 && (comment || top > 1) && text ~ /^[ \t]*#[ \t]*(if|elif|else|endif)([^A-Za-z0-9_]|$)/) {
    fail(number, "comentário ou texto atravessa #if, #elif, #else ou #endif: feche antes da diretiva")
    unreadable = 1
    comment = 0
    top = 1
  }
  if (top == 1 && !comment && text ~ /^[ \t]*#/) {
    if (text ~ /^[ \t]*#[ \t]*if([^A-Za-z0-9_]|$)/) conditional++
    else if (text ~ /^[ \t]*#[ \t]*endif([^A-Za-z0-9_]|$)/) conditional--
    i = len + 1
  }
  while (i <= len) {
    c = substr(text, i, 1)
    d = substr(text, i + 1, 1)
    kind = mode[top]
    if (comment) {
      j = index(substr(text, i), "*/")
      if (j == 0) break
      comment = 0
      i += j + 1
      continue
    }
    # Salta de uma vez o trecho sem nada que mude o estado.
    if (!format[top]) {
      if (kind == "code") j = match(substr(text, i), /["$@\/(){:}\047]|\[|\]/)
      else j = match(substr(text, i), /["{}\\]/)
      j = j ? RSTART - 1 : len - i + 1
      if (j > 0) {
        if (kind == "code") out = out substr(text, i, j)
        i += j
        continue
      }
    }
    if (kind == "code" && format[top]) {
      if (c == "}") { i += closing[top]; top-- }
      else if (c == "\\" && mode[top - 1] == "string") i += 2
      else i++
    } else if (kind == "code") {
      if (c == "/" && d == "/") break
      if (c == "/" && d == "*") { comment = 1; opened = number; out = out " "; i += 2 }
      else if (c == "\047") {
        for (j = i + 1; j <= len && substr(text, j, 1) != "\047"; j++) if (substr(text, j, 1) == "\\") j++
        if (j > len) { fail(number, "caractere sem fim: não dá para ler o resto do arquivo"); unreadable = 1 }
        out = out "\""
        i = j + 1
      } else if (c == "\"" || c == "$" || c == "@") {
        at = 0; dollars = 0
        for (j = i; substr(text, j, 1) == "$" || substr(text, j, 1) == "@"; j++)
          if (substr(text, j, 1) == "@") at = 1; else dollars++
        quotes = run(text, j, "\"")
        if (quotes == 0) { out = out substr(text, i, j - i); i = j; continue }
        out = out "\""
        opened = number
        if (!at && quotes == 2) { i = j + 2; continue }
        push(at ? "verbatim" : quotes >= 3 ? "raw" : "string")
        dollar[top] = dollars
        width[top] = quotes
        i = j + (mode[top] == "raw" ? quotes : 1)
      } else if (top > 1 && c == "}" && depth[top] == 0) { i += closing[top]; top-- }
      else if (top > 1 && c == ":" && depth[top] == 0) {
        if (d == ":") { out = out "::"; i += 2 } else { format[top] = 1; i++ }
      } else {
        if (c == "(" || c == "[" || c == "{") depth[top]++
        else if (c == ")" || c == "]" || c == "}") depth[top]--
        out = out c
        i++
      }
    } else if (kind == "raw") {
      if (c == "\"") {
        quotes = run(text, i, "\"")
        if (quotes >= width[top]) top--
        i += quotes
      } else if (c == "{" && dollar[top] > 0) {
        j = run(text, i, "{")
        i += j
        if (j >= dollar[top]) { push("code"); closing[top] = dollar[top - 1] }
      } else i++
    } else {
      if (kind == "string" && c == "\\") i += 2
      else if (kind == "verbatim" && c == "\"" && d == "\"") i += 2
      else if (c == "\"") { top--; i++ }
      else if (c == "{" && dollar[top] > 0) {
        if (d == "{") i += 2; else { push("code"); closing[top] = 1; i++ }
      } else i++
    }
  }
  if (mode[top] == "string") { fail(number, "texto sem fim: não dá para ler o resto do arquivo"); unreadable = 1; top = 1 }
  count++
  code[count] = out
  where[count] = number
}

function end_file(    k, j, rest, before, after, offset, at, name, tail) {
  if (file == "") return
  if (!unreadable && (comment || top > 1))
    fail(opened, "comentário ou texto sem fim: não dá para ler o resto do arquivo")
  for (k = 1; k <= count; k++) {
    rest = code[k]
    offset = 0
    while ((at = index(rest, "namespace")) > 0) {
      before = substr(code[k], 1, offset + at - 1)
      after = substr(code[k], offset + at + 9)
      offset += at + 8
      rest = after
      if (before ~ /[A-Za-z0-9_@]$/ || after ~ /^[A-Za-z0-9_]/) continue
      name = ""
      if (before ~ /^[ \t]*$/ && match(after, /^[ \t]+[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/)) {
        name = substr(after, 1, RLENGTH)
        tail = substr(after, RLENGTH + 1)
        sub(/^[ \t]+/, "", name)
        sub(/^[ \t]+/, "", tail)
        for (j = k + 1; tail == "" && j <= count; j++) { tail = code[j]; sub(/^[ \t]+/, "", tail) }
        if (tail !~ /^[;{]/) name = ""
      }
      if (name != "") print "N " name
      else fail(where[k], "declaração de namespace ilegível: escreva \"namespace Nome\" numa linha só dela")
    }
  }
}

FNR == 1 {
  end_file()
  begin_file()
  if ($0 ~ /^(\377\376|\376\377)/) fail(1, "arquivo em UTF-16 ou UTF-32: grave em UTF-8")
  sub(/^\357\273\277/, "")
}

# O C# também termina linha em CR sozinho, U+0085, U+2028 e U+2029.
{
  sub(/\r$/, "")
  gsub(/\302\205|\342\200\250|\342\200\251/, "\r")
  number = FNR
  pieces = split($0, piece, "\r")
  if (pieces == 0) scan("")
  for (p = 1; p <= pieces; p++) scan(piece[p])
}

END { end_file() }
