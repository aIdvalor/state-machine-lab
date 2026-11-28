# state-machine-lab

Deterministic lab for order/payment/refund state machines under failure. Design: `docs/design.md`.

```
npm install
npm test         # unit + scenario + seeded property tests
npm run build    # bundles src/ui.ts -> site/app.js
npm run e2e      # page: no-network, CSP, axe at 390px and 1280px, screenshots
npm run scan     # gitleaks
```
Open `site/index.html` through any static server. Private, local only: no remote.
