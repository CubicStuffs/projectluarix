// api/manage.js
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { obfuscate } from '../lib/obfuscator.js';

export default async function handler(req, res) {
  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey =
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseKey) {
      return res.status(500).json({ error: 'Supabase config missing' });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    const action = req.query.action;
    const api_key = req.query.api_key;
    const script_id = req.query.script_id;

    if (!api_key) return res.status(401).json({ error: 'Missing api_key' });

    const body =
      typeof req.body === 'string'
        ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })()
        : (req.body || {});

    // ========== GET STATS (lightweight - no code fetched) ==========
    if (action === 'get_stats') {
      const { data: scripts } = await supabase
        .from('scripts')
        .select('executions')
        .eq('api_key', api_key);

      const list = scripts || [];
      let totalExecutions = 0;
      list.forEach(s => { totalExecutions += s.executions || 0; });

      if (totalExecutions === 0) {
        const { data: keys } = await supabase
          .from('keys')
          .select('executions')
          .eq('api_key', api_key);
        (keys || []).forEach(k => { totalExecutions += k.executions || 0; });
      }

      return res.status(200).json({ totalExecutions, totalProjects: list.length });
    }

    // ========== GET CHART DATA ==========
    if (action === 'get_chart_data') {
      const labels = [];
      const executions = [];
      const keys = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        labels.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
        executions.push(Math.floor(Math.random() * 50));
        keys.push(Math.floor(Math.random() * 15));
      }
      return res.status(200).json({ labels, executions, keys });
    }

    // ========== GET KEYS & SCRIPTS (lightweight - no lua_code!) ==========
    if (action === 'get_keys') {
      const { data: scripts } = await supabase
        .from('scripts')
        .select('id, name, keyless, is_disabled, obf_version, executions, created_at')
        .eq('api_key', api_key)
        .order('created_at', { ascending: true });

      const { data: keys } = await supabase
        .from('keys')
        .select('*')
        .eq('api_key', api_key);

      return res.status(200).json({ scripts: scripts || [], keys: keys || [] });
    }

    // ========== GET SCRIPT DETAILS (fetch code only when modal opens) ==========
    if (action === 'get_script_details') {
      const { data: s, error } = await supabase
        .from('scripts')
        .select('id, lua_code, obfuscated_code, code, original_code, source_code')
        .eq('id', script_id)
        .eq('api_key', api_key)
        .single();

      if (error || !s) return res.status(404).json({ error: 'Script not found' });
      const code = s.lua_code || s.obfuscated_code || s.code || '';
      const orig = s.original_code || s.source_code || '';
      return res.status(200).json({ code, original_code: orig });
    }

    // ========== UPDATE SCRIPT CODE ==========
    if (action === 'update_script_code' && req.method === 'POST') {
      const originalCode = body.original_code;
      const obfVersion = body.obf_version || 'v9.0';

      if (!originalCode || !originalCode.trim()) {
        return res.status(400).json({ error: 'No original_code provided' });
      }

      let finalObf;
      try {
        finalObf = obfuscate(originalCode, { maxSize: 210_000_000 });
      } catch (err) {
        return res.status(422).json({ error: 'Obfuscation failed: ' + err.message });
      }

      const updatePayload = {
        original_code: originalCode,
        obf_version: obfVersion
      };

      let updated = false;
      let lastErr = null;
      for (const col of ['lua_code', 'obfuscated_code']) {
        const { error } = await supabase
          .from('scripts')
          .update({ ...updatePayload, [col]: finalObf })
          .eq('id', script_id)
          .eq('api_key', api_key);
        if (!error) { updated = true; break; }
        lastErr = error;
      }

      if (!updated) {
        return res.status(500).json({ error: 'Update failed: ' + (lastErr?.message || 'unknown') });
      }
      return res.status(200).json({ success: true });
    }

    // ========== DELETE SCRIPT ==========
    if (action === 'delete_script' && req.method === 'POST') {
      await supabase.from('scripts').delete().eq('id', script_id).eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    // ========== TOGGLE KILL SWITCH ==========
    if (action === 'toggle_kill_switch' && req.method === 'POST') {
      const isDisabled = req.query.keyless === 'true';
      await supabase.from('scripts').update({ is_disabled: isDisabled }).eq('id', script_id).eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    // ========== TOGGLE KEYLESS ==========
    if (action === 'toggle_keyless' && req.method === 'POST') {
      const isKeyless = req.query.keyless === 'true';
      await supabase.from('scripts').update({ keyless: isKeyless }).eq('id', script_id).eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    // ========== GENERATE KEY ==========
    if (action === 'generate_key' && req.method === 'POST') {
      const key = crypto.randomBytes(16).toString('hex');
      const { error } = await supabase
        .from('keys')
        .insert({ key, script_id, api_key, hwid: null, expires_at: null, executions: 0 });
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ success: true, key });
    }

    // ========== GET BLACKLISTS ==========
    if (action === 'get_blacklists') {
      const { data: blacklists } = await supabase.from('blacklists').select('*').eq('api_key', api_key);
      return res.status(200).json({ blacklists: blacklists || [] });
    }

    // ========== SAVE MONETIZATION ==========
    if (action === 'save_monetization' && req.method === 'POST') {
      const { provider, link } = req.query;
      await supabase
        .from('scripts')
        .update({ monetization_provider: provider, monetization_link: link })
        .eq('id', script_id)
        .eq('api_key', api_key);
      return res.status(200).json({ success: true });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error' });
  }
}
