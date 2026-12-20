// api/raw.js
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { generateLoader } from './loader.js';

export default async function handler(req, res) {
  const { key } = req.query;
  if (!key) return res.status(400).type('text/plain').send('-- Error: Missing script key.');

  const ua = req.headers['user-agent'] || '';
  const isRoblox = ua.includes('Roblox') || ua.includes('WinInet');
  const host = req.headers.host || 'luarix.vercel.app';
  const apiBase = `https://${host}`;

  if (!isRoblox) {
    const html = `<!DOCTYPE html><html><head><title>Luarix | Secure Loader</title>
<style>body{background:#0a0a0a;color:#fff;font-family:monospace;padding:2rem}
pre{background:#1a1a1a;padding:1rem;border-radius:6px;overflow-x:auto}
h1{color:#00ff88}.note{color:#888;margin-top:1.5rem}</style></head>
<body><h1>Luarix | Secure Loader</h1>
<p>Copy the code below and paste it in your executor:</p>
<pre>loadstring(game:HttpGet("${apiBase}/api/raw?key=${key}"))()</pre>
<p class="note">Protected By Luarix</p></body></html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  }

  try {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
      return res.status(500).type('text/plain').send('-- Error: Server config missing.');
    }
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

    const { data: script, error } = await supabase
      .from('scripts')
      .select('lua_code')
      .eq('id', key)
      .single();

    if (error || !script || !script.lua_code) {
      return res.status(404).type('text/plain').send('-- Error: Script not found.');
    }

    const token = crypto.randomBytes(16).toString('hex');
    const store = globalThis.__luarixPayloads || (globalThis.__luarixPayloads = new Map());
    store.set(key, {
      payload: script.lua_code,
      token,
      expires: Date.now() + 60 * 1000,
    });

    const loader = generateLoader({ payloadId: key, token, apiBase });

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(200).send(loader);
  } catch (e) {
    return res.status(500).type('text/plain').send('-- Error fetching script.');
  }
}
