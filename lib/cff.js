// lib/cff.js — safe mode: control-flow wale code ko skip karta hai
export function flatten(code) {
  const dangerous = /\b(function|if|for|while|do|repeat|until|end|then|else|elseif|break|continue|goto|return)\b/;
  if (dangerous.test(code)) return code;

  const stmts = code.split('\n').map(s => s.trim()).filter(Boolean);
  if (stmts.length < 2) return code;

  const st = '_c' + Math.random().toString(36).slice(2, 8);
  let body = '';
  stmts.forEach((s, i) => {
    body += `  ${i === 0 ? 'if' : 'elseif'} ${st} == ${i} then\n    ${s}\n    ${st} = ${i + 1}\n`;
  });
  body += `  else\n    break\n  end\n`;
  return `local ${st} = 0\nwhile true do\n${body}end`;
}
