import { readdirSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';

/**
 * Keeps the dependency rules of the architecture from eroding silently.
 * It reads the import statements of every file under src/ and fails on any that
 * crosses a layer or module boundary in the wrong direction.
 *
 * Three rules:
 *  1. Layers: dependencies point inwards (presentation/infrastructure -> application -> domain).
 *  2. Modules: a module may only depend on the modules listed for it below.
 *  3. Public API: an import into another module must target that module's index.ts.
 *     Imports inside a module are unrestricted by this rule.
 */

const SRC = resolve(__dirname, '../../src');

const LAYERS = ['domain', 'application', 'presentation', 'infrastructure'] as const;
type Layer = (typeof LAYERS)[number];

/** Which layers a layer may import from. Dependencies point inwards, towards the domain. */
const ALLOWED_LAYERS: Record<Layer, Layer[]> = {
  domain: ['domain'],
  application: ['application', 'domain'],
  presentation: ['presentation', 'application', 'domain'],
  infrastructure: ['infrastructure', 'application', 'domain'],
};

/** Packages a layer must never import. The domain stays free of every framework. */
const FORBIDDEN_PACKAGES: Partial<Record<Layer, RegExp[]>> = {
  domain: [/^@nestjs\//, /^typeorm$/, /^pg$/, /^express$/, /^class-validator$/, /^class-transformer$/, /^bcryptjs$/],
  application: [/^typeorm$/, /^@nestjs\/typeorm$/, /^pg$/, /^express$/, /^bcryptjs$/, /^@nestjs\/jwt$/],
  presentation: [/^typeorm$/, /^@nestjs\/typeorm$/, /^pg$/],
};

/** Which other modules a module may import. Every module may import "shared". */
const MODULE_DEPENDENCIES: Record<string, string[]> = {
  shared: [],
  auth: ['users'],
  users: [],
  // For ProviderAvailabilityReader, which decides whether open requests are visible to a provider.
  requests: ['users'],
};

/** Composition roots wire everything together, so the module rules do not apply to them. */
const COMPOSITION_ROOTS = ['database'];

/**
 * Known violations that are tolerated until the code behind them is replaced.
 * Each entry must match a real import: once the import is gone the entry fails the suite
 * and has to be deleted, so the list cannot outlive the dependency it excuses.
 */
const TEMPORARY_EXCEPTIONS: string[] = [];

/**
 * Intentional database-level exceptions: SQL in one module that reads a table owned by
 * another. No TypeScript import is involved, so the import rules cannot see them; this
 * list is the complete, reviewed set, and the suite fails if a new one appears.
 */
const FOREIGN_TABLE_READS: Record<string, string[]> = {
  // The accept transaction: it locks the provider's row in users and reads users.is_available
  // in the same transaction as the write, which is what keeps the accept atomic.
  'requests/infrastructure/typeorm-request.repository.ts': ['users'],
};

/** Which module owns which table. */
const TABLE_OWNERS: Record<string, string> = { users: 'users', service_requests: 'requests' };

const MODULES = [...Object.keys(MODULE_DEPENDENCIES), ...COMPOSITION_ROOTS];

interface Import {
  /** Importing file, relative to src/, with forward slashes. */
  file: string;
  specifier: string;
  /** For relative imports: the imported path, relative to src/. */
  target?: string;
}

function place(path: string): { module: string | null; layer: Layer | null } {
  const parts = path.split('/');
  return {
    module: MODULES.includes(parts[0]) ? parts[0] : null,
    layer: parts.find((part): part is Layer => (LAYERS as readonly string[]).includes(part)) ?? null,
  };
}

function violation({ file, specifier, target }: Import): string | null {
  const from = place(file);
  if (from.layer && FORBIDDEN_PACKAGES[from.layer]?.some((pkg) => pkg.test(specifier))) {
    return `${file}: the ${from.layer} layer must not import "${specifier}"`;
  }
  if (!target) return null;

  const to = place(target);
  if (from.layer && to.layer && !ALLOWED_LAYERS[from.layer].includes(to.layer)) {
    return `${file}: the ${from.layer} layer must not import the ${to.layer} layer (${target})`;
  }
  const crossesModules = from.module && to.module && from.module !== to.module;
  if (crossesModules && !COMPOSITION_ROOTS.includes(from.module!) && to.module !== 'shared') {
    if (!MODULE_DEPENDENCIES[from.module!]?.includes(to.module!)) {
      return `${file}: module "${from.module}" must not depend on module "${to.module}" (${target})`;
    }
    if (target !== to.module && target !== `${to.module}/index`) {
      return `${file}: import "${to.module}" through its index.ts, not ${target}`;
    }
  }
  return null;
}

const exceptionKey = ({ file, target }: Import) => `${file} -> ${target}`;

function sourceFiles(dir = ''): string[] {
  return readdirSync(resolve(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = posix.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

function importsOf(file: string): Import[] {
  const source = readFileSync(resolve(SRC, file), 'utf8');
  return [...source.matchAll(/^(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map(([, specifier]) => ({
    file,
    specifier,
    target: specifier.startsWith('.') ? posix.join(posix.dirname(file), specifier) : undefined,
  }));
}

describe('architecture', () => {
  const files = sourceFiles();
  const imports = files.flatMap(importsOf);

  it('knows every top-level folder under src/, so a new module cannot escape the rules', () => {
    const folders = readdirSync(SRC, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(folders.filter((folder) => !MODULES.includes(folder))).toEqual([]);
  });

  it('reads the real source tree', () => {
    expect(files).toContain('shared/domain/domain-error.ts');
    expect(imports).toContainEqual({
      file: 'shared/presentation/domain-exception.filter.ts',
      specifier: '../domain/domain-error',
      target: 'shared/domain/domain-error',
    });
  });

  it('has no import that breaks a layer or module boundary', () => {
    const violations = imports
      .filter((i) => !TEMPORARY_EXCEPTIONS.includes(exceptionKey(i)))
      .map(violation)
      .filter(Boolean);
    expect(violations).toEqual([]);
  });

  it('has no temporary exception that outlived its violation', () => {
    const stillViolating = imports.filter((i) => violation(i)).map(exceptionKey);
    expect(TEMPORARY_EXCEPTIONS.filter((e) => !stillViolating.includes(e))).toEqual([]);
  });

  it('reads another module\'s table only in the documented places', () => {
    const found: Record<string, string[]> = {};
    for (const file of files) {
      const { module } = place(file);
      if (!module || COMPOSITION_ROOTS.includes(module)) continue;
      const source = readFileSync(resolve(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      const tables = Object.keys(TABLE_OWNERS).filter(
        (table) => TABLE_OWNERS[table] !== module && new RegExp(`\\b(FROM|JOIN|UPDATE|INTO)\\s+${table}\\b`, 'i').test(source),
      );
      if (tables.length) found[file] = tables;
    }
    expect(found).toEqual(FOREIGN_TABLE_READS);
  });

  it('accepts an import of another module through its index.ts', () => {
    expect(violation({ file: 'auth/application/login.handler.ts', specifier: '../../users', target: 'users' })).toBeNull();
    expect(violation({ file: 'auth/auth.module.ts', specifier: '../users/index', target: 'users/index' })).toBeNull();
  });

  // Proves the rules above can fail, so a green run means something.
  it.each([
    ['a framework in the domain', 'requests/domain/service-request.ts', '@nestjs/common', undefined],
    ['the ORM in the domain', 'requests/domain/service-request.ts', 'typeorm', undefined],
    ['the ORM in a use case', 'requests/application/commands/accept-request.handler.ts', 'typeorm', undefined],
    ['domain reaching outwards', 'requests/domain/service-request.ts', '../infrastructure/x', 'requests/infrastructure/x'],
    ['a use case reaching into persistence', 'users/application/x.handler.ts', '../infrastructure/y', 'users/infrastructure/y'],
    ['a controller reaching into persistence', 'users/presentation/x.controller.ts', '../infrastructure/y', 'users/infrastructure/y'],
    ['the shared kernel depending on a feature', 'shared/domain/actor.ts', '../../users/x', 'users/x'],
    ['users depending on auth', 'users/presentation/x.ts', '../../auth/y', 'auth/y'],
    ['requests reaching past the users public API', 'requests/application/x.ts', '../../users/infrastructure/user.orm-entity', 'users/infrastructure/user.orm-entity'],
    ['users depending on requests', 'users/application/x.ts', '../../requests', 'requests'],
    ['a deep import past a public API', 'auth/application/login.handler.ts', '../../users/application/user.repository', 'users/application/user.repository'],
    ['a password library in a use case', 'auth/application/login.handler.ts', 'bcryptjs', undefined],
    ['a token library in a use case', 'auth/application/login.handler.ts', '@nestjs/jwt', undefined],
  ])('rejects %s', (_case, file, specifier, target) => {
    expect(violation({ file, specifier, target })).toEqual(expect.any(String));
  });
});
