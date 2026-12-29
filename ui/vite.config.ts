import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Electron opens the built page straight from disk, so its links have to be relative.
export default defineConfig({ plugins: [react()], base: "./", build: { target: "chrome140" } });
