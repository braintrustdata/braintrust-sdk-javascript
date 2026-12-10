// Every @tanstack/ai-openai alias must load the @tanstack/ai copy of its own
// variant. pnpm resolves aliased peers to a single version, so replace the
// adapter's peer with a regular dependency on the matching core version.
const { dependencies } = require("./package.json");

const coreByAdapterVersion = new Map();
for (const [alias, spec] of Object.entries(dependencies)) {
  const adapterVersion = /^npm:@tanstack\/ai-openai@(.+)$/.exec(spec)?.[1];
  const coreSpec =
    dependencies[alias.replace("tanstack-ai-openai-", "tanstack-ai-")];
  if (adapterVersion && coreSpec) {
    coreByAdapterVersion.set(
      adapterVersion,
      coreSpec.replace("npm:@tanstack/ai@", ""),
    );
  }
}

module.exports = {
  hooks: {
    readPackage(pkg) {
      const core =
        pkg.name === "@tanstack/ai-openai" &&
        coreByAdapterVersion.get(pkg.version);
      if (core) {
        delete pkg.peerDependencies["@tanstack/ai"];
        pkg.dependencies = { ...pkg.dependencies, "@tanstack/ai": core };
      }
      return pkg;
    },
  },
};
