-- kitsune-trophy-toasts backend: file access for the frontend.
--
-- The toast itself is built and shown frontend-side (see frontend/takeover.ts).
-- This side only does what the browser context cannot: persist settings, read the
-- bundled sounds/fonts and user-picked audio files (returned as base64), and keep a
-- small on-disk cache (achievement rarity + icons) so everything works offline.

local logger = require("logger")
local millennium = require("millennium")
local json = require("json")

local PLUGIN_NAME = "kitsune-trophy-toasts"
local MAX_SOUND_BYTES = 8 * 1024 * 1024
local MAX_TEXT_BYTES = 2 * 1024 * 1024
local SOUND_EXTS = { mp3 = true, wav = true, ogg = true, m4a = true, flac = true, opus = true }
local CACHE_NAMESPACES = { rarity = true, icons = true }

local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

local function b64_encode(data)
    local out, n, i = {}, #data, 1
    while i <= n do
        local b1 = data:byte(i)
        local b2 = data:byte(i + 1)
        local b3 = data:byte(i + 2)
        local c1 = math.floor(b1 / 4)
        local c2 = (b1 % 4) * 16 + (b2 and math.floor(b2 / 16) or 0)
        local c3 = b2 and ((b2 % 16) * 4 + (b3 and math.floor(b3 / 64) or 0)) or 64
        local c4 = b3 and (b3 % 64) or 64
        out[#out + 1] = B64:sub(c1 + 1, c1 + 1) .. B64:sub(c2 + 1, c2 + 1)
            .. (c3 == 64 and "=" or B64:sub(c3 + 1, c3 + 1))
            .. (c4 == 64 and "=" or B64:sub(c4 + 1, c4 + 1))
        i = i + 3
    end
    return table.concat(out)
end

-- millennium.get_install_path() returns the millennium folder, not the plugin's own.
local function plugin_dir()
    return millennium.get_install_path() .. "/plugins/" .. PLUGIN_NAME
end

local ok_ffi, ffi = pcall(require, "ffi")
if ok_ffi then
    pcall(function()
        ffi.cdef [[ int CreateDirectoryA(const char* path, void* sa); ]]
    end)
end

local function ensure_dir(path)
    if ok_ffi then pcall(function() ffi.C.CreateDirectoryA(path, nil) end) end
end

-- io.open takes the path in the ANSI code page, so a UTF-8 path with accents
-- ("D:\\...\\Músicas\\...") cannot be opened with it. Those go through the
-- wide-char Windows API instead.
local wide_ok = false
if ok_ffi then
    wide_ok = pcall(function()
        ffi.cdef [[
            int MultiByteToWideChar(unsigned int cp, unsigned long flags, const char* src, int srclen, wchar_t* dst, int dstlen);
            void* CreateFileW(const wchar_t* name, unsigned long access, unsigned long share, void* sa, unsigned long disp, unsigned long flags, void* tmpl);
            int GetFileSizeEx(void* h, long long* size);
            int ReadFile(void* h, void* buf, unsigned long n, unsigned long* read, void* ov);
            int CloseHandle(void* h);
        ]]
    end)
end

local function read_file_wide(path, max_bytes)
    if not wide_ok then return nil end
    local ok, data = pcall(function()
        local CP_UTF8, GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING = 65001, 0x80000000, 1, 3
        local n = ffi.C.MultiByteToWideChar(CP_UTF8, 0, path, -1, nil, 0)
        if n <= 0 then return nil end
        local wpath = ffi.new("wchar_t[?]", n)
        if ffi.C.MultiByteToWideChar(CP_UTF8, 0, path, -1, wpath, n) <= 0 then return nil end
        local h = ffi.C.CreateFileW(wpath, GENERIC_READ, FILE_SHARE_READ, nil, OPEN_EXISTING, 0, nil)
        if h == nil or ffi.cast("intptr_t", h) == -1 then return nil end
        local result
        local size = ffi.new("long long[1]")
        if ffi.C.GetFileSizeEx(h, size) ~= 0 then
            local len = tonumber(size[0])
            if len <= max_bytes then
                local buf = ffi.new("uint8_t[?]", math.max(len, 1))
                local got = ffi.new("unsigned long[1]")
                if len == 0 then
                    result = ""
                elseif ffi.C.ReadFile(h, buf, len, got, nil) ~= 0 and got[0] == len then
                    result = ffi.string(buf, len)
                end
            end
        end
        ffi.C.CloseHandle(h)
        return result
    end)
    return ok and data or nil
end

local function read_file(path, mode)
    local f = io.open(path, mode or "rb")
    if not f then
        if type(path) == "string" and path:find("[\128-\255]") then
            return read_file_wide(path, MAX_SOUND_BYTES)
        end
        return nil
    end
    local data = f:read("*a")
    f:close()
    return data
end

-- Write through a temp file + rename so a crash never leaves a half-written file.
local function write_file(path, data)
    local tmp = path .. ".tmp"
    local f, err = io.open(tmp, "wb")
    if not f then return false, tostring(err) end
    f:write(data)
    f:close()
    os.remove(path)
    local ok, rerr = os.rename(tmp, path)
    if not ok then return false, tostring(rerr) end
    return true
end

local function decode(payload)
    local ok, parsed = pcall(json.decode, payload)
    if ok and type(parsed) == "table" then return parsed end
    return nil
end

local function fail(msg)
    return json.encode({ ok = false, error = msg })
end

-- Frontend has no file-log access; this is its passthrough into the plugin log.
function DebugLog(payload)
    logger:info("[js] " .. tostring(payload))
    return ""
end

-- Settings are stored verbatim as the JSON text the frontend sends (it owns the
-- schema and defaults); we only check that it parses.
function LoadSettings()
    return read_file(plugin_dir() .. "/settings.json", "r") or "{}"
end

function SaveSettings(payload)
    if type(payload) ~= "string" or #payload > MAX_TEXT_BYTES or not decode(payload) then
        return fail("invalid payload")
    end
    local ok, err = write_file(plugin_dir() .. "/settings.json", payload)
    if not ok then return fail(err) end
    return json.encode({ ok = true })
end

-- A file shipped with the plugin (bundled sound or font), as base64.
function ReadAsset(payload)
    local p = decode(payload)
    if not p or type(p.name) ~= "string" then return fail("invalid payload") end
    local path
    if p.kind == "sound" and p.name:match("^[%w_%-]+$") then
        path = plugin_dir() .. "/assets/sounds/" .. p.name .. ".wav"
    elseif p.kind == "font" and p.name:match("^[%w%._%-]+%.woff2$") and not p.name:find("%.%.") then
        path = plugin_dir() .. "/assets/fonts/" .. p.name
    else
        return fail("unknown asset")
    end
    local data = read_file(path)
    if not data then return fail("not found") end
    return json.encode({ ok = true, data = b64_encode(data) })
end

-- An audio file the user picked with the native dialog, as base64.
function ReadSoundFile(payload)
    local p = decode(payload)
    if not p or type(p.path) ~= "string" then return fail("invalid payload") end
    local ext = p.path:lower():match("%.([a-z0-9]+)$")
    if not ext or not SOUND_EXTS[ext] then return fail("unsupported format") end
    local data = read_file(p.path)
    if not data then return fail("cannot open file") end
    if #data > MAX_SOUND_BYTES then return fail("file too large") end
    return json.encode({ ok = true, ext = ext, data = b64_encode(data) })
end

-- Small text cache: cache/<namespace>/<key>.txt (rarity maps, icons as data: URIs).
local function cache_path(ns, key)
    if not CACHE_NAMESPACES[ns] or type(key) ~= "string" or not key:match("^[%w_%-]+$") then return nil end
    return plugin_dir() .. "/cache/" .. ns .. "/" .. key .. ".txt"
end

function CachePut(payload)
    local p = decode(payload)
    if not p or type(p.data) ~= "string" or #p.data > MAX_TEXT_BYTES then return fail("invalid payload") end
    local path = cache_path(p.ns, p.key)
    if not path then return fail("invalid key") end
    ensure_dir(plugin_dir() .. "/cache")
    ensure_dir(plugin_dir() .. "/cache/" .. p.ns)
    local ok, err = write_file(path, p.data)
    if not ok then return fail(err) end
    return json.encode({ ok = true })
end

function CacheGet(payload)
    local p = decode(payload)
    if not p then return fail("invalid payload") end
    local path = cache_path(p.ns, p.key)
    local data = path and read_file(path)
    if not data then return fail("miss") end
    return json.encode({ ok = true, data = data })
end

-- Of the given keys, which are not cached yet.
function CacheMissing(payload)
    local p = decode(payload)
    local missing = {}
    if p and type(p.keys) == "table" then
        for _, key in ipairs(p.keys) do
            local path = cache_path(p.ns, key)
            local f = path and io.open(path, "rb")
            if f then f:close() else missing[#missing + 1] = key end
        end
    end
    -- json.encode would turn an empty Lua table into {}; the frontend expects a list.
    if #missing == 0 then return '{"missing":[]}' end
    return json.encode({ missing = missing })
end

-- Global unlock percentages for an app, from Steam's public Web API. Done here
-- because the Steam client's browser context cannot reach api.steampowered.com
-- (cross-origin). Only the appid is sent. Returns the response body untouched.
local ok_http, http = pcall(require, "http")

function FetchRarity(payload)
    local p = decode(payload)
    local appid = p and tostring(p.appid or "")
    if not appid or not appid:match("^%d+$") then return fail("invalid appid") end
    if not ok_http then return fail("http module unavailable") end
    local url = "https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v0002/?gameid="
        .. appid .. "&format=json"
    local ok, response, err = pcall(http.get, url, { timeout = 4 })
    if not ok then return fail(tostring(response)) end
    if not response then return fail(tostring(err or "request failed")) end
    if response.status ~= 200 then return fail("HTTP " .. tostring(response.status)) end
    return json.encode({ ok = true, data = response.body })
end

-- Saved presets <-> a JSON file. Export goes to exports/ inside the plugin folder.
function ExportPresets(payload)
    if type(payload) ~= "string" or #payload > MAX_TEXT_BYTES or not decode(payload) then
        return fail("invalid payload")
    end
    ensure_dir(plugin_dir() .. "/exports")
    local path = plugin_dir() .. "/exports/trophy-toasts-presets-" .. os.date("%Y%m%d-%H%M%S") .. ".json"
    local ok, err = write_file(path, payload)
    if not ok then return fail(err) end
    return json.encode({ ok = true, path = path })
end

function ImportPresets(payload)
    local p = decode(payload)
    if not p or type(p.path) ~= "string" or not p.path:lower():match("%.json$") then
        return fail("not a .json file")
    end
    local data = read_file(p.path, "r")
    if not data then return fail("cannot open file") end
    if #data > MAX_TEXT_BYTES or not decode(data) then return fail("invalid file") end
    return json.encode({ ok = true, data = data })
end

local function on_load()
    logger:info(PLUGIN_NAME .. " loaded with Millennium " .. millennium.version())
    millennium.ready()
end

local function on_unload()
    logger:info(PLUGIN_NAME .. " unloaded")
end

local function on_frontend_loaded()
    logger:info(PLUGIN_NAME .. " frontend loaded")
end

return {
    on_load = on_load,
    on_unload = on_unload,
    on_frontend_loaded = on_frontend_loaded,
}
