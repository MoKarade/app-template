/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular-dependencies',
      comment: 'Circular dependencies between modules are forbidden.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-unresolved-imports',
      comment: 'Unresolved imports break builds or runtime.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'domain-must-be-pure',
      comment: 'src/domain/ must have 0 React, 0 DOM, 0 services, 0 store, 0 UI, 0 network.',
      severity: 'error',
      from: { path: '^src/domain/' },
      to: {
        path: '^(src/(services|store|components)|node_modules/(react|react-dom|firebase))',
      },
    },
    {
      name: 'services-no-ui-or-store',
      comment: 'src/services/ must not import components or store.',
      severity: 'error',
      from: { path: '^src/services/' },
      to: { path: '^src/(components|store)/' },
    },
    {
      name: 'components-no-direct-services',
      comment: 'UI components talk to store/domain, not directly to Firebase/network services.',
      severity: 'error',
      from: { path: '^src/components/' },
      to: { path: '^src/services/' },
    },
    {
      name: 'prod-no-dev-deps',
      comment: 'Application code must not import devDependencies.',
      severity: 'error',
      from: { path: '^(src|cloudrun/proxy)/', pathNot: 'build-engines\\.mjs$' },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-tests-in-prod',
      comment: 'Production code must never import tests.',
      severity: 'error',
      from: { path: '^(src|cloudrun|scripts)/' },
      to: { path: '^tests/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path: '^(dist|node_modules|coverage|playwright-report|test-results|cloudrun/proxy/dist)/',
    },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
  },
};
