// api/payload.js
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const SECRET = process.env.LUARIX_SECRET || process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || 'luarix_fallback_secret';

function verifyToken(key, token) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const expiresAt = parseInt(parts[0], 10);
  const sig = parts[1];
  if (!expiresAt || Date.now() > expiresAt) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(`${key}.${expiresAt}`).digest('hex');
  return sig === expected;
}

export default async function handler(req, res) {
  const id = req.query.id || req.query.key;
  const token = req.headers['x-token'] || req.query.token;
  if (!id || !token) return res.status(400).type('text/plain').send('missing');
  if (!verifyToken(id, token)) return res.status(403).type('text/plain').send('bad token');

  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data: script, error } = await supabase.from('scripts').select('*').eq('id', id).single();
    if (error || !script) return res.status(404).type('text/plain').send('not found');
    if (script.is_disabled) return res.status(403).type('text/plain').send('Script Disabled');

    const code = script.lua_code || script.obfuscated_code || script.code || '';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send(code);
  } catch (e) {
    return res.status(500).type('text/plain').send('server error');
  }
}
