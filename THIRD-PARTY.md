# Third-party software

The course text, the site's own code (`src/`, `scripts/`), the demo
application (`images/app`) and the lab files (`lab/`) are under the MIT
license ([LICENSE](LICENSE)).

The published site also contains software of others, unmodified, under their
own licenses.

## The cluster in the page

| What | Version | License | Source |
| --- | --- | --- | --- |
| [Tabernetes](https://github.com/jkroepke/tabernetes): Kubernetes compiled to WebAssembly, with a terminal, and pods on a Linux kernel compiled to WebAssembly | npm package `@jkroepke/tabernetes` 2.2.0, copied to `tabernetes/` of the site | MIT | https://github.com/jkroepke/tabernetes |
| Everything that package bundles: Kubernetes, the Go runtime, the shell, xterm.js, the Linux kernel of the pods (GPL-2.0) and more | as shipped in 2.2.0 | Apache-2.0, MIT, BSD, ISC, MPL-2.0, GPL-2.0 | Listed by its authors in `tabernetes/THIRD-PARTY.md` of the site, with full license texts in `tabernetes/assets/THIRD-PARTY-LICENSES.txt` and the kernel's source location in `tabernetes/assets/vm/licenses/` |

The site uses the package as published. Nothing in it was changed.

## Container images

The site serves these images to the pods of the browser cluster, from
`registry/`. They are copies of the public `linux/arm64` images, layer for
layer, made by `scripts/registry.mjs`. `registry/images.json` on the site
lists each one with its digest.

| Image on the site | Copied from | License | Source |
| --- | --- | --- | --- |
| `busybox:1.37` | `docker.io/library/busybox:1.37` | GPL-2.0-only | https://busybox.net/downloads/ |
| `alpine:3.25` | `docker.io/library/alpine:3.25` | several, see the image: busybox is GPL-2.0-only, musl is MIT | https://gitlab.alpinelinux.org/alpine/aports |
| `nginx:1.30`, `nginx:1.31` | `docker.io/library/nginx:1.30-alpine-slim`, `:1.31-alpine-slim` | BSD-2-Clause (nginx) on Alpine Linux | https://github.com/nginx/docker-nginx |
| `valkey/valkey:9` | `docker.io/valkey/valkey:9-alpine` | BSD-3-Clause (Valkey) on Alpine Linux | https://github.com/valkey-io/valkey-container |
| `bootcamp/app:v1`, `:v2`, `:v3` | built here from `images/app`, on the `busybox:1.37` layer | MIT (the program) on busybox (GPL-2.0-only) | `images/app` in this repository |

## Libraries of the site

| What | Version | License | Use |
| --- | --- | --- | --- |
| [Mermaid](https://github.com/mermaid-js/mermaid) | 13.0.0 | MIT | Draws the diagrams in the browser. `assets/vendor/mermaid.min.js` on the site. |
| [Figtree](https://github.com/erikdkennedy/figtree) (through `@fontsource-variable/figtree`) | 6.0.0 | SIL Open Font License 1.1 | The typeface of the site. `assets/vendor/figtree.woff2` and `figtree-italic.woff2`, with the license text beside them. |
| [markdown-it](https://github.com/markdown-it/markdown-it) | 15.2.1 | MIT | Turns the chapters into HTML at build time. Not shipped to the browser. |
| [puppeteer-core](https://github.com/puppeteer/puppeteer) | 26.3.0 | Apache-2.0 | Drives a browser for the checks. Not shipped. |

Kubernetes is a registered trademark of The Linux Foundation. This course is
not affiliated with or endorsed by the Kubernetes project, the Cloud Native
Computing Foundation, Amazon Web Services or the authors of the software above.
