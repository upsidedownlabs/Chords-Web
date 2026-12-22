import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// Local builds may use .env; CI supplies the repository owner directly.
if (fs.existsSync('.env')) {
  if (typeof process.loadEnvFile === 'function') process.loadEnvFile();
  else (await import('@next/env')).default.loadEnvConfig(process.cwd());
}

// Get `__dirname` equivalent in ES module
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isGithubActor = process.env.NEXT_PUBLIC_GITHUB_ACTOR === "upsidedownlabs" || process.env.NEXT_PUBLIC_GITHUB_ACTOR === undefined;

// Get the BASE_PATH dynamically
const basePath = isGithubActor ? "" : "/Chords-Web";


// Define the manifest object
const manifest = {
  name: "Chords",
  short_name: "Chords",
  start_url: `${basePath}/`,
  display: "standalone",
  icons: [
    { src: `${basePath}/chords-logo-192x192.png`, sizes: "192x192", type: "image/png" },
    { src: `${basePath}/chords-logo-512x512.png`, sizes: "512x512", type: "image/png" },
  ],
  screenshots: [
    { src: `${basePath}/screenshot-chords.png`, sizes: "1280x720", type: "image/png", form_factor: "wide" },
  ],
};

// Generate `manifest.json` in the `public/` directory
const outputPath = path.join(__dirname, "../public/manifest.json");
fs.writeFileSync(outputPath, JSON.stringify(manifest, null, 2));
