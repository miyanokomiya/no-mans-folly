import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";

/**
 * Directories React Compiler is applied to. Everything else is left uncompiled.
 * Add a directory here to expand the coverage.
 */
const COMPILED_PATHS = [
  /\/src\/components\/(atoms|molecules)\/.+\.tsx?$/,
  /\/src\/components\/(floatMenu|linkMenu|shapeInspectorPanel)\/.+\.tsx?$/,
  /\/src\/components\/(appToolbar|framePanel|navigations|shapeTreePanel|sheets)\/.+\.tsx?$/,
  // "PreviewDialog" depends on the canvas hooks.
  /\/src\/components\/(?!PreviewDialog)[^/]+\.tsx?$/,
  /\/src\/(contexts|google\/hooks)\/.+\.tsx?$/,
  // Compile the canvas hook along with the canvas.
  /\/src\/hooks\/(?!canvas\.)[^/]+\.tsx?$/,
];

/**
 * Keep "@babel/core" on v7 while "babel-plugin-react-compiler" depends on "@babel/types" v7.
 * With v8, it silently skips functions having default values in destructured props.
 *
 * Shared by "vite.config.ts" and "vitest.config.ts" so that unit tests run against the same output as the app.
 */
export function reactCompiler() {
  const preset = reactCompilerPreset();
  preset.rolldown.filter = { ...preset.rolldown.filter, id: { include: COMPILED_PATHS, exclude: /\.spec\.tsx?$/ } };
  return babel({ presets: [preset] });
}
