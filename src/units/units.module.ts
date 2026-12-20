import { Module } from '@nestjs/common';
import { UnitConverter } from './unit-converter.js';

@Module({
  providers: [UnitConverter],
  exports: [UnitConverter],
})
export class UnitsModule {}
