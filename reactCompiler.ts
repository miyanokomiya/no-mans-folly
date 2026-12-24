import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";

/**
 * Keep "@babel/core" on v7 while "babel-plugin-react-compiler" depends on "@babel/types" v7.
 * With v8, it silently skips functions having default values in destructured props.
 *
 * Shared by "vite.config.ts" and "vitest.config.ts" so that unit tests run against the same output as the app.
 */
export function reactCompiler() {
  const preset = reactCompilerPreset();
  preset.rolldown.filter = { ...preset.rolldown.filter, id: { include: /\/src\/.+\.tsx?$/, exclude: /\.spec\.tsx?$/ } };
  return babel({ presets: [preset] });
}
