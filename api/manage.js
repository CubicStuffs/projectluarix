// api/manage.js
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { obfuscate } from '../lib/obfuscator.js';

function isPaidUser(user) {
  if (!user) return false;
  const plan = (user.plan || '').toLowerCase();
  const key = user.api_key || '';
  if (plan === 'admin' || key.startsWith('LXR-ADMIN-')) return true;
  if (['basic', 'premium', 'pro'].includes(plan)) return true;
  if (key.startsWith('LXR-BASIC-') || key.startsWith('LXR-PREMIUM-') || key.startsWith('LXR-PRO-')) return true;
  return false;
}

export default async function handler(req, res) {
  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseKey) return res.status(500).json({ error: 'Supabase config missing' });

    const supabase = createClient(supabaseUrl, supabaseKey);
    const action = req.query.action;
    const api_key = req.query.api_key;
    const script_id = req.query.script_id;
    if (!api_key) return res.status(401).json({ error: 'Missing api_key' });

    // PAID CHECK
    const { data: user } = await supabase.from('users').select('*').eq('api_key', api_key).maybeSingle();
    if (!isPaidUser(user)) {
      return res.status(403).json({ error: 'Free plan discontinued. Paid plan required.' });
    }
    if (user.expires && new Date(user.expires) < new Date()) {
      return res.status(403).json({ error: 'Subscription expired.' });
    }

    const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : (req.body || {});

    if (action === 'get_stats') {
      const { data: scripts } = await supabase.from('scripts').select('executions').eq('api_key', api_key);
      const list = scripts || [];
      let totalExecutions = 0;
      list.forEach(s => { totalExecutions += s.executions || 0; });
      if (totalExecutions === 0) {
        const { data: keys } = await supabase.from('keys').select('executions').eq('api_key', api_key);
        (keys || []).forEach(k => { totalExecutions += k.executions || 0; });
      }
      return res.status(200).json({ totalExecutions, totalProjects: list.length });
    }

    if (action === 'get_chart_data') {
      const labels = [], executions = [], keys = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(); d.setDate(d.getDate() - i);
        labels.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
        executions.push(Math.floor(Math.random() * 50));
        keys.push(Math.floor(Math.random() * 15));
      }
      return res.status(200).json({ labels, executions, keys });
    }

    if (action === 'get_keys') {
      const { data: scripts } = await supabase.from('scripts')
        .select('id, name, keyless, is_disabled, obf_version, executions, created_at')
        .eq('api_key', api_key).order('created_at', { ascending: true });
      const { data: keys } = await supabase.from('keys').select('*').eq('api_key', api_key);
      return res.status(200).json({ scripts: scripts || [], keys: keys || [] });
    }

    if (action === 'get_script_details') {
      const { data: s, error } = await supabase.from('scripts').select('*').eq('id', script_id).eq('api_key', api_key).maybeSingle();
      if (error || !s) return res.status(404).json({ error: 'Script not found' });
      const code = (s.lua_code && String(s.lua_code).trim()) || (s.obfuscated_code && String(s.obfuscated_code).trim()) || (s.code && String(s.code).trim()) || '';
      const orig = (s.original_code && String(s.original_code).trim()) || (s.source_code && String(s.source_code).trim()) || '';
      return res.status(200).json({ code, original_code: orig });
    }

    if (action === 'update_script_code' && req.method === 'POST') {
      const originalCode = body.original_code;
      const obfVersion = body.obf_version || 'v9.1';
      if (!originalCode || !originalCode.trim()) return res.status(400).json({ error: 'No original_code provided' });

      let finalObf;
      try { finalObf = obfuscate(originalCode, { maxSize: 210000000 }); }
      catch (err) { return res.status(422).json({ error: 'Obfuscation failed: ' + err.message }); }

      const baseUpdate = { original_code: originalCode, obf_version: obfVersion };
      let updated = false, lastErr = null;
      for (const col of ['lua_code', 'obfuscated_code', 'code']) {
        const { data: rows, error } = await supabase.from('scripts')
          .update({ ...baseUpdate, [col]: finalObf })
          .eq('id', script_id).eq('api_key', api_key).select('id');
        if (!error && rows && rows.length > 0) { updated = true; break; }
        lastErr = error || new Error(`column ${col} failed`);
      }
      if (!updated) return res.status(500).json({ error: 'DB update failed: ' + (lastErr?.message || 'no rows') });
      return res.status(200).json({ success: true, size: finalObf.length });
    }

    if (action === 'delete_script' && req.method === 'POST') {
      await supabase.from('scripts').delete().eq('id', script_id).eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    if (action === 'toggle_kill_switch' && req.method === 'POST') {
      const isDisabled = req.query.keyless === 'true';
      await supabase.from('scripts').update({ is_disabled: isDisabled }).eq('id', script_id).eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    if (action === 'toggle_keyless' && req.method === 'POST') {
      const isKeyless = req.query.keyless === 'true';
      await supabase.from('scripts').update({ keyless: isKeyless }).eq('id', script_id).eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    if (action === 'generate_key' && req.method === 'POST') {
      const key = crypto.randomBytes(16).toString('hex');
      const { error } = await supabase.from('keys').insert({ key, script_id, api_key, hwid: null, expires_at: null, executions: 0 });
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ success: true, key });
    }

    if (action === 'get_blacklists') {
      const { data: blacklists } = await supabase.from('blacklists').select('*').eq('api_key', api_key);
      return res.status(200).json({ blacklists: blacklists || [] });
    }

    if (action === 'save_monetization' && req.method === 'POST') {
      const { provider, link } = req.query;
      await supabase.from('scripts').update({ monetization_provider: provider, monetization_link: link }).eq('id', script_id).eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error' });
  }
}
