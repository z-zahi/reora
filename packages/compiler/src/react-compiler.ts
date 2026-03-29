import type babel from "@babel/core";
import babelCore from "@babel/core";
import BabelPluginReactCompiler from "babel-plugin-react-compiler";

export interface ReactCompilerPluginOptions {
  filter?: RegExp;
  reactCompilerConfig?: babel.PluginOptions;
}

function b64enc(value: string | Buffer): string {
  return Buffer.from(value).toString("base64");
}

function toUrl(map: babel.BabelFileResult["map"]): string {
  return `data:application/json;charset=utf-8;base64,${b64enc(JSON.stringify(map))}`;
}

function isSourceLikePath(filePath: string): boolean {
  return filePath.includes("/src/")
    || filePath.includes("\\src\\")
    || filePath.includes("/.reora/cache/generated/")
    || filePath.includes("\\.reora\\cache\\generated\\");
}

export function shouldCompileWithReactCompiler(filePath: string): boolean {
  if (!/\.[jt]sx$/.test(filePath)) {
    return false;
  }
  if (!isSourceLikePath(filePath)) {
    return false;
  }
  if (filePath.includes("/node_modules/") || filePath.includes("\\node_modules\\")) {
    return false;
  }
  if (filePath.includes("/dist/") || filePath.includes("\\dist\\")) {
    return false;
  }
  if (filePath.includes("/test/") || filePath.includes("\\test\\")) {
    return false;
  }
  if (filePath.includes("/packages/runtime/") || filePath.includes("\\packages\\runtime\\")) {
    return false;
  }
  if (filePath.includes("/packages/compiler/") || filePath.includes("\\packages\\compiler\\")) {
    return false;
  }
  if (filePath.includes("/packages/protocol/") || filePath.includes("\\packages\\protocol\\")) {
    return false;
  }
  if (filePath.includes("/.reora/cache/entries/") || filePath.includes("\\.reora\\cache\\entries\\")) {
    return false;
  }
  if (filePath.includes("/__reora__/") || filePath.includes("\\__reora__\\")) {
    return false;
  }
  if (/[/\\]src[/\\]app[/\\].*[/\\]route\.[jt]sx$/.test(filePath)) {
    return false;
  }
  if (/[/\\]src[/\\]app[/\\]actions\.[jt]sx$/.test(filePath)) {
    return false;
  }
  return true;
}

export function reactCompiler(options: ReactCompilerPluginOptions = {}): Bun.BunPlugin {
  const filter = options.filter ?? /\.[jt]sx$/;
  const reactCompilerConfig = options.reactCompilerConfig ?? {};

  return {
    name: "react-compiler",
    target: "browser",
    setup({ onLoad }) {
      onLoad({ filter }, async (args) => {
        if (!shouldCompileWithReactCompiler(args.path)) {
          return;
        }

        const input = await Bun.file(args.path).text();
        const result = await babelCore.transformAsync(input, {
          filename: args.path,
          plugins: [[BabelPluginReactCompiler, reactCompilerConfig]],
          parserOpts: {
            plugins: ["jsx", "typescript"],
          },
          ast: false,
          sourceMaps: true,
          configFile: false,
          babelrc: false,
        });

        if (result == null) {
          return {
            contents: input,
            loader: args.path.endsWith("x") ? "tsx" : "ts",
          };
        }

        const { code, map } = result;
        return {
          contents: `${code}\n//# sourceMappingURL=${toUrl(map)}`,
          loader: args.path.endsWith("x") ? "tsx" : "ts",
        };
      });
    },
  };
}
