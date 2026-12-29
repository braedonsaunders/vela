import { TurboModuleRegistry, type TurboModule } from 'react-native';
import { config } from './config';

interface VegaSurfaceAvailability extends TurboModule {
  guideAvailable(): boolean;
  collectionAvailable(): boolean;
  controlsAvailable(): boolean;
}

export function hasVegaSurface(surface: 'guideAvailable' | 'collectionAvailable' | 'controlsAvailable'): boolean {
  let available = false;
  try {
    available = TurboModuleRegistry.get<VegaSurfaceAvailability>('VelaSurfaceAvailability')?.[surface]() === true;
  } catch {
    // Vega can launch without an optional native component package.
  }
  if (config.guideDiagnostics) console.info('VelaVega surface', surface, available);
  return available;
}
