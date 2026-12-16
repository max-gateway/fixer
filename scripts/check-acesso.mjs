#!/usr/bin/env node
// O Keycloak só autentica; quem autoriza é o control plane. Reprova o código que lê permissão, papel ou conta do token, que decide por nome de papel,
// que escreve no Keycloak ou que abre o token fora do módulo de autenticação.
// Guia: https://github.com/max-gateway/platform/blob/main/docs/INTEGRAR_CONTROL_PLANE.md
// Uso: npm run check:acesso (sem dependências; roda também no pre-push). O que é próprio deste repositório está em acesso.config.mjs.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const CREDENTIAL = String.raw`\b(?:payload|claims|token|decoded|jwt|principal)\s*(?:\??\.|(?:\?\.)?\[\s*['"])`;
export const RULES = {
  'permissao-do-token': {
    why: 'permissão, papel ou conta lidos do token: pergunte ao control plane pelo @max-gateway/auth',
    re: new RegExp(String.raw`\b(?:realm_access|resource_access)\b|\bmg_(?:tenant|stores|catalogs)\b|${CREDENTIAL}(?:scope|organization|roles|groups)\b`),
  },
  'conta-no-login': {
    why: 'o login não pede organização, papel nem conta ao Keycloak: pergunte ao control plane',
    re: /\borganization:(?:\*|\$\{)|\bKEYCLOAK_ORGANIZATIONS\b|\bscope['"]?\s*[:=]\s*['"`][^'"`]*\b(?:organization|roles|groups)\b/,
  },
  'papel-no-codigo': {
    why: 'decisão por nome de papel: confira a permissão do manifesto',
    re: /\b(?:user|principal|member)\??\.roles\??\.(?:includes|some|indexOf|find)\(/,
  },
  'escrita-no-keycloak': {
    why: 'administração do Keycloak: o cadastro é no control plane',
    re: /admin\/realms|KeycloakAdmin/,
  },
  'leitor-de-token': {
    why: 'biblioteca de token fora do módulo de autenticação',
    re: /(?:from\s+|require\(\s*|import\(\s*)['"](?:jose|jsonwebtoken|jwt-decode|@nestjs\/jwt)['"]/,
  },
};

const COMMENT = /^\s*(?:\/\/|\/?\*)/;
const CODE = /\.(?:ts|tsx|js|mjs|cjs)$/;
const TEST = /\.(?:spec|test|d)\.|-spec\./;
const SKIP = new Set(['node_modules', 'dist', 'build', '.next', 'coverage', 'test', 'tests', '__tests__']);

/** Achados de um arquivo: `[{ rule, path, line, text }]`. Linha inteira de comentário não conta. */
export function scan(path, text) {
  return text.split(/\r?\n/).flatMap((l, i) =>
    COMMENT.test(l) ? [] : Object.entries(RULES).filter(([, r]) => r.re.test(l)).map(([rule]) => ({ rule, path, line: i + 1, text: l.trim().slice(0, 140) })));
}

/** Separa o que reprova do que tem exceção escrita. Exceção que não acha mais nada também reprova: a lista só encolhe. */
export function judge(findings, exceptions) {
  const covers = (e, f) => e.rule === f.rule && e.path === f.path;
  return {
    blocking: findings.filter((f) => !exceptions.some((e) => covers(e, f))),
    stale: exceptions.filter((e) => !findings.some((f) => covers(e, f))),
    unexplained: exceptions.filter((e) => !e.reason?.trim() || !(e.rule in RULES)),
  };
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (CODE.test(e.name) && !TEST.test(e.name)) out.push(p);
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { roots, authModules, exceptions } = await import('./acesso.config.mjs');
  const repo = fileURLToPath(new URL('../', import.meta.url));
  // A própria verificação cita os nomes proibidos.
  const files = roots.flatMap((r) => walk(join(repo, r))).filter((p) => !/[\\/]scripts[\\/](?:check-acesso|acesso\.config)\.mjs$/.test(p));
  const inAuth = (f) => f.rule === 'leitor-de-token' && authModules.some((m) => f.path.startsWith(m));
  const findings = files.flatMap((p) => scan(relative(repo, p).replace(/\\/g, '/'), readFileSync(p, 'utf8'))).filter((f) => !inAuth(f));
  const { blocking, stale, unexplained } = judge(findings, exceptions);
  for (const f of blocking) console.error(`${f.path}:${f.line}  ${f.rule}: ${RULES[f.rule].why}\n    ${f.text}`);
  for (const e of stale) console.error(`exceção sem uso, remova de scripts/acesso.config.mjs: ${e.rule} em ${e.path}`);
  for (const e of unexplained) console.error(`exceção sem motivo ou com regra desconhecida: ${e.rule} em ${e.path}`);
  const bad = blocking.length + stale.length + unexplained.length;
  console.log(bad ? `check:acesso reprovado: ${bad} problema(s)` : `check:acesso ok: ${files.length} arquivos, ${exceptions.length} exceção(ões) escrita(s)`);
  process.exit(bad ? 1 : 0);
}
