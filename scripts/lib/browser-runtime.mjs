import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function firstExisting(candidates) {
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

function playwrightCandidates() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_CORE_PATH) candidates.push(process.env.PLAYWRIGHT_CORE_PATH);
  candidates.push(path.resolve(process.cwd(), 'node_modules', 'playwright-core', 'index.mjs'));
  candidates.push(
    path.join(
      os.homedir(),
      '.cache',
      'codex-runtimes',
      'codex-primary-runtime',
      'dependencies',
      'node',
      'node_modules',
      'playwright-core',
      'index.mjs',
    ),
  );
  const npxRoot = path.join(os.homedir(), 'AppData', 'Local', 'npm-cache', '_npx');
  if (fs.existsSync(npxRoot)) {
    for (const entry of fs.readdirSync(npxRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      candidates.push(path.join(npxRoot, entry.name, 'node_modules', 'playwright-core', 'index.mjs'));
      candidates.push(path.join(npxRoot, entry.name, 'node_modules', '@playwright', 'test', 'node_modules', 'playwright-core', 'index.mjs'));
    }
  }
  const cuaRoot = path.join(os.homedir(), 'AppData', 'Local', 'OpenAI', 'Codex', 'runtimes', 'cua_node');
  if (fs.existsSync(cuaRoot)) {
    for (const entry of fs.readdirSync(cuaRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      candidates.push(path.join(cuaRoot, entry.name, 'bin', 'node_modules', 'playwright-core', 'index.mjs'));
    }
  }
  return candidates;
}

const playwrightPath = firstExisting(playwrightCandidates());
if (!playwrightPath) {
  throw new Error(`playwright-core not found; set PLAYWRIGHT_CORE_PATH. searched: ${playwrightCandidates().join('; ')}`);
}

export const { chromium } = await import(pathToFileURL(playwrightPath).href);

export function resolveChromiumExecutable() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH) candidates.push(process.env.PLAYWRIGHT_EXECUTABLE_PATH);
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const programFiles = process.env.ProgramFiles || 'C:/Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)';
  const systemChrome = [
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  const bundledChromium = path.join(localAppData, 'ms-playwright', 'chromium-1243', 'chrome-win64', 'chrome.exe');
  candidates.push(...(process.platform === 'win32' ? [...systemChrome, bundledChromium] : [bundledChromium, ...systemChrome]));
  const browserCacheRoots = [
    path.join(localAppData, 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
  ];
  for (const base of browserCacheRoots) {
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('chromium-')) {
        candidates.push(path.join(base, entry.name, 'chrome-win64', 'chrome.exe'));
        candidates.push(path.join(base, entry.name, 'chrome-linux', 'chrome'));
        candidates.push(path.join(base, entry.name, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'));
        candidates.push(path.join(base, entry.name, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'));
      }
    }
  }
  const executable = firstExisting(candidates);
  if (!executable) throw new Error(`Chromium executable not found; set PLAYWRIGHT_EXECUTABLE_PATH. searched: ${candidates.join('; ')}`);
  return executable;
}

export function workspaceRoot(metaUrl) {
  return path.resolve(path.dirname(fileURLToPath(metaUrl)), '..');
}
