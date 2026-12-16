import type { App } from '../../core/app';
import type { DeviceInstance } from '../../core/device';
import type { DeviceDriver } from '../../core/types';
import { peristalticHeadView } from './peristalticHead';
import { rotaryValveView } from './rotaryValve';

/** Pictures a module can ask for on its card (`views` in the driver). Add a kind here and in types.ts. */
export function makeView(kind: NonNullable<DeviceDriver['views']>[number]['kind'], app: App, dev: DeviceInstance): { el: HTMLElement; update: () => void } {
  switch (kind) {
    case 'rotaryValve':
      return rotaryValveView(app, dev);
    case 'peristalticHead':
      return peristalticHeadView(app, dev);
  }
}
