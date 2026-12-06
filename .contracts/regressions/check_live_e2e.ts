#!/usr/bin/env bun
/**
 * Standing contract: live E2E verification of canonry's Unbrowse SEO client
 * against local unbrowse-node (http://127.0.0.1:7788).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { keccak256Hex } from '../../packages/integration-dataforseo/src/unbrowse-sign';
import { unbrowseSeoFetch, extractOrganicResults } from '../../packages/integration-dataforseo/src/unbrowse';

function resolveToken(): string {
  const fromEnv = (process.env.UNBROWSE_AGENT_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  const bin = '/Applications/Unbrowse.app/Contents/MacOS/unbrowse-node';
  if (existsSync(bin)) {
    return execFileSync(bin, ['agent', 'token'], { encoding: 'utf8', timeout: 10000 }).trim();
  }
  return '';
}

async function main() {
  if (keccak256Hex(Buffer.from('')) !== 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470') {
    throw new Error('keccak256("") vector mismatch');
  }
  const unit = extractOrganicResults({
    links: [
      {
        text: 'Rust Programming Language Rust Programming Language https://www.rust-lang.org › en-US',
        url: 'https://www.google.com/goto?url=CAES_CANONRY',
      },
    ],
  });
  if (unit.length !== 1 || unit[0].url !== 'https://www.rust-lang.org/en-US') {
    throw new Error(`breadcrumb decode failed: ${JSON.stringify(unit)}`);
  }

  process.env.UNBROWSE_NODE = process.env.UNBROWSE_NODE || 'http://127.0.0.1:7788';
  const tok = resolveToken();
  if (tok) process.env.UNBROWSE_AGENT_TOKEN = tok;

  // 1. Live Google SERP lookup via unbrowseSeoFetch
  const serp = await unbrowseSeoFetch(
    'serp/google/organic/live/advanced',
    { keyword: 'rust programming language', language_code: 'en', location_code: 2840, depth: 10 },
  );
  const serpItems: any[] = (serp.tasks?.[0]?.result?.[0] as any)?.items || [];
  if (serp.cost !== 0 || serpItems.length < 2) {
    throw new Error(`unexpected live SERP envelope: ${JSON.stringify(serp).slice(0, 300)}`);
  }

  // 2. Live keyword overview / suggestions via Google Autocomplete (volume must be null)
  const kw = await unbrowseSeoFetch(
    'dataforseo_labs/google/keyword_suggestions/live',
    { keyword: 'rust programming', language_code: 'en', location_code: 2840, limit: 10 },
  );
  const kwItems: any[] = (kw.tasks?.[0]?.result?.[0] as any)?.items || [];
  if (kwItems.length < 3 || kwItems.some((i) => i?.keyword_info?.search_volume !== null)) {
    throw new Error(`unexpected live autocomplete envelope: count=${kwItems.length}`);
  }

  const domains = serpItems.slice(0, 4).map((i) => i.domain);
  console.log(
    `PASS: canonry Unbrowse SEO client live E2E verified (serp=${serpItems.length} items, top_domains=${JSON.stringify(domains)}, suggestions=${kwItems.length}, search_volume=null, cost=0)`
  );
}

main().catch((err) => {
  console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
