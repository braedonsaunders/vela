// Release builds leave lab-build.json empty (`{}`) and run standalone: the viewer adds
// Ether, Jellyfin, Emby or Plex on the Connect screen. Lab builds inject temporary overrides
// via scripts/build-lab.sh without pinning a lab endpoint in source control.
export interface VegaLabBuild {
  server?: string;
  skin?: string;
  returnTo?: string;
  startRoutes?: string;
  probeMedia?: boolean;
  guideDiagnostics?: boolean;
}

const labBuild = require('../lab-build.json') as VegaLabBuild;
const pkg = require('../../vela/package.json') as { version: string };

export const config = {
  /** Pinned Ether server for lab builds only; empty in release builds (standalone Connect flow). */
  server: typeof labBuild.server === 'string' ? labBuild.server.trim() : '',
  user: '',
  password: '',
  mock: false,
  appVersion: pkg.version,
  buildNumber: 1,
  /** Default to the shared Cinematic skin on Vega; lab builds may override via lab-build.json. */
  skin:
    typeof labBuild.skin === 'string' && labBuild.skin.trim()
      ? labBuild.skin.trim()
      : 'cinematic-doc',
  startRoutes: typeof labBuild.startRoutes === 'string' ? labBuild.startRoutes : '',
  returnTo: typeof labBuild.returnTo === 'string' ? labBuild.returnTo : undefined,
  probeMedia: labBuild.probeMedia === true,
  guideDiagnostics: labBuild.guideDiagnostics === true,
};
