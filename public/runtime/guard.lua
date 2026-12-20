-- public/runtime/guard.lua
-- Anti-debug / anti-dumper guard. Payload ke shuru me inject hota hai.
do
  local _g = (getfenv and getfenv()) or _G

  -- 1. Known dumper / tracer hooks
  if _g.visualizer or _g.saveinstance or _g.decompile or _g.dumpstring then
    return
  end

  -- 2. loadstring existence check (executor me hona chahiye)
  if type(_g.loadstring) ~= "function" and type(_g.load) ~= "function" then
    return
  end

  -- 3. Hooked string.dump check (dumpers often override)
  if type(string.dump) == "function" then
    local ok, res = pcall(string.dump, function() return 1 end)
    if ok and type(res) ~= "string" then return end
  end

  -- 4. Suspicious debug library presence
  if _g.debug and type(_g.debug.getinfo) == "function" then
    local ok = pcall(_g.debug.getinfo, 1, "S")
    -- Some executors expose debug legitimately; only abort if getinfo fails weirdly
    if not ok then return end
  end
end
