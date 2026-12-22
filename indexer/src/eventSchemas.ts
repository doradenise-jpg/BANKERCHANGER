import { logger } from './logger';
import { EVENT_SCHEMAS } from '../../contracts/shared/event-schemas';

// Schema definitions live in the shared registry so the indexer and backend
// validate against the same source. Re-exported here for existing importers.
export * from '../../contracts/shared/event-schemas';

// Metric counters
export const indexer_schema_validation_failures_total: Record<string, number> = {};

export interface EventValidationContext {
  /** Contract address (C...) that emitted the event, included in failure logs. */
  contractId?: string;
  /** Alias for {@link contractId}. */
  contractAddress?: string;
  ledgerSequence?: number;
  batchId?: number;
}

/**
 * Validates parsed event data against its schema.
 * Returns true if valid, false if invalid (and emits metrics/logs error).
 *
 * When invalid, the failure is logged together with the originating contract
 * address and ledger for fast incident triage.
 */
export function validateEventSchema(
  eventType: string,
  data: any,
  context: EventValidationContext = {},
): boolean {
  const schema = EVENT_SCHEMAS[eventType];
  if (!schema) {
    // If no schema defined for an event type, permit it by default
    return true;
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    indexer_schema_validation_failures_total[eventType] =
      (indexer_schema_validation_failures_total[eventType] || 0) + 1;

    const contractAddress = context.contractId ?? context.contractAddress;

    logger.error(
      {
        eventType,
        event_type: eventType,
        contractId: contractAddress,
        contractAddress,
        contract: contractAddress,
        ledgerSequence: context.ledgerSequence,
        ledger: context.ledgerSequence,
        batchId: context.batchId,
        metric: `indexer_schema_validation_failures_total{event_type="${eventType}"}`,
        count: indexer_schema_validation_failures_total[eventType],
        errors: result.error.errors,
        data,
      },
      `Schema validation failed for event type ${eventType} from contract ${contractAddress ?? 'unknown'}: event will be skipped`,
    );
    return false;
  }

  return true;
}
