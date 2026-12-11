---
"@notation/build": patch
"@notation/cloudflare": patch
---

A Worker whose default export is a `WorkerEntrypoint` class with only RPC methods now deploys. Cloudflare refused its upload with "The uploaded script has no registered event handlers. (10068)", because the default export had no event handler, such as `fetch`, and no named export was a class or a function. The bundle of a `$worker`, or of `bundle()` with `platform: "workerd"`, now also exports a default-exported class by its name, such as `export { Github }`. When the module already exports another value under that name, the class takes the name with a suffix, such as `Github_1`.
