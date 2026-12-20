export { NumberingService } from './application/numbering-service.js';
export type {
  NumberingCounterRepositoryPort,
  NumberingOfficeRef,
  NumberingRequest,
  TakenNumber,
} from './domain/numbering.js';
export { DrizzleNumberingCounterRepository } from './infrastructure/counter-repository.js';
