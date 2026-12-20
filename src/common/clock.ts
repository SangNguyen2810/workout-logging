import { Global, Injectable, Module } from '@nestjs/common';
import { localDate, type IsoDate } from './dates.js';

/** The only source of "now" and "today". There is no server timezone: "today" always names one. */
export interface Clock {
  now(): Date;
  today(timeZone: string): IsoDate;
}

export const CLOCK = Symbol('CLOCK');

@Injectable()
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }

  today(timeZone: string): IsoDate {
    return localDate(this.now(), timeZone);
  }
}

/** A clock frozen at one instant, for tests and scripts that need a fixed "now". */
export function fixedClock(iso: string): Clock {
  const now = new Date(iso);
  return {
    now: () => new Date(now),
    today: (timeZone) => localDate(now, timeZone),
  };
}

@Global()
@Module({
  providers: [{ provide: CLOCK, useClass: SystemClock }],
  exports: [CLOCK],
})
export class ClockModule {}
