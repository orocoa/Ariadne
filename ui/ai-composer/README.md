# Ariadne AI composer

The TypeScript/Motion adapter enhances the six existing conversation forms. It
keeps their native textarea, submit button, attachment controller and model
selector. The VI manifest owns visual values and motion settings; the generated
browser bundle runs without Node.js or an external CDN.
The product target is the desktop app. Compact controls accommodate narrow
desktop panes; there is no separate mobile design or mobile acceptance target.

```sh
pnpm install --frozen-lockfile
pnpm build
```

Build from this directory. Vite writes `public/ai-composer.js`; edit `src/index.ts`
and rebuild instead of changing that file directly. CSS is maintained in
`public/ai-composer.css`, using generated VI tokens and icons.

Search is an explicit, frozen choice for each DISCUSS request. It defaults off
and is available only for the existing Codex public-search adapter. DeepMind
switches the actual supported reasoning effort through the existing selection
and consent path; it never selects another model. The component creates no
sample replies or automatic model requests.

Visual reference: the user-supplied Skiper 81 Prompt export, SHA-256
`5eb8760fda23fdd3df3738ad056f519bf7859f96864e95d01c703bc93d89dc61`.
The original exported project and its build remain in the ignored project work
directory. Ariadne retains its existing bilingual typography and confirmed-data
boundaries. Motion is pinned to the supplied version 14.2.0; license and source
attribution are included in `public/third-party/ai-composer-notices.txt`. The
`motion/mini` runtime drives DOM width/opacity transitions, including interrupted
toggles; hidden elements settle without committing unrendered animation styles.
The adapter owns its placeholder and dynamic mode labels so the shared language
layer cannot restore an older domain placeholder. It follows the actual locale
and keeps the existing external textarea label accessible.
