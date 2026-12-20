// lib/cff.js
// Conservative Control-Flow Flattening — safe mode.
// Sirf straight-line code (assignments / calls / local decls) ko flatten karta hai.
// Agar koi bhi block/control keyword mile to skip kar deta hai (script break na ho).

function flatten(code) {
  const dangerous = /\b(function|if|for|while|do|repeat|until|end|then|else|elseif|break|continue|goto|return)\b/;
  if (dangerous.test(code)) return code;

  const stmts = splitSimple(code);
  if (stmts.length < 2) return code;

  const locals = [];
  const processed = stmts.map(s => {
    const multi = s.match(/^local\s+([a-zA-Z_]\w*(?:\s*,\s*[a-zA-Z_]\w*)*)\s*=\s*([\s\S]+)$/);
    if (multi) {
      multi[1].split(',').forEach(v => locals.push(v.trim()));
      return `${multi[1]} = ${multi[2]}`;
    }
    const decl = s.match(/^local\s+([a-zA-Z_]\w*(?:\s*,\s*[a-zA-Z_]\w*)*)$/);
    if (decl) {
      decl[1].split(',').forEach(v => locals.push(v.trim()));
      return '';
    }
    return s;
  });

  const uniqueLocals = [...new Set(locals)];
  const st = '_c' + Math.random().toString(36).slice(2, 8);
  let body = '';
  processed.forEach((s, i) => {
    const kw = i === 0 ? 'if' : 'elseif';
    body += `  ${kw} ${st} == ${i} then\n`;
    if (s) body += `    ${s.replace(/\n/g, '\n    ')}\n`;
    body += `    ${st} = ${i + 1}\n`;
  });
  body += `  else\n    break\n  end\n`;

  const localDecl = uniqueLocals.length ? `local ${uniqueLocals.join(', ')}\n` : '';
  return `${localDecl}local ${st} = 0\nwhile true do\n${body}end`;
}

function splitSimple(code) {
  const stmts = [];
  let cur = '', depth = 0, inStr = null, i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\' && i + 1 < code.length) { cur += code[++i]; }
      else if (ch === inStr) inStr = null;
      i++; continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; cur += ch; i++; continue; }
    if (ch === '-' && code[i + 1] === '-') {
      while (i < code.length && code[i] !== '\n') cur += code[i++];
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    if (ch === '\n' && depth === 0) {
      if (cur.trim()) stmts.push(cur.trim());
      cur = ''; i++; continue;
    }
    cur += ch; i++;
  }
  if (cur.trim()) stmts.push(cur.trim());
  return stmts;
}

module.exports = { flatten };
