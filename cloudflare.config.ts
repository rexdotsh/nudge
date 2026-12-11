import { bindings, defineConfig, exports, triggers } from 'cf/config';

// Each instance is its own Worker; NUDGE_WORKER names the one a build is for.
const name = process.env.NUDGE_WORKER ?? 'nudge';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-10-01',
    entrypoint: 'src/worker/index.ts',
    workersDev: true,
    previewUrls: false,
    observability: { enabled: true, headSamplingRate: 0.05 },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    triggers: [triggers.scheduled({ schedule: '0 * * * *' })],
    env: {
      NUDGE: bindings.durableObject({ worker: name, exportName: 'NudgeDO' }),
      AUTH_SECRET: bindings.secret(),
      SETUP_CODE: bindings.secret(),
      VAPID_JWK: bindings.secret(),
    },
    exports: {
      NudgeDO: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
