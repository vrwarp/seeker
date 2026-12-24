/** `seeker devices`: the audio inputs this machine offers. */

import { listInputDevices } from '../audio/index.ts';
import type { Io } from '../cli.ts';

export async function devicesCommand(_argv: readonly string[], io: Io): Promise<number> {
  const devices = await listInputDevices();
  if (devices.length === 0) {
    io.out('No audio input devices were found.');
    return 0;
  }
  io.out('Audio inputs. Put the id (the first column) in the configuration as audio.device:');
  for (const device of devices) {
    // On Linux an id belongs to one sound system; the configuration has to name it when it is not the default.
    const backend = device.backend === 'alsa' ? '\t(also set audio.backend: alsa)' : '';
    io.out(`  ${device.id}\t${device.name}${backend}`);
  }
  return 0;
}
