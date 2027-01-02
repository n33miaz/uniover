import { type FlowState, type Row, describeFlow } from './tv-flow-harness';
import { STATUS_ROWS } from './tv-flow-rows-status';
import { ADD_ROWS } from './tv-flow-rows-add';
import { ACCEPT_ROWS } from './tv-flow-rows-accept';
import { PAIR_ROWS } from './tv-flow-rows-pair';

const TABLE: Readonly<Record<Exclude<FlowState, `adb:${string}` | `pc:${string}`>, Row>> = {
  ...STATUS_ROWS,
  ...ADD_ROWS,
  ...ACCEPT_ROWS,
  ...PAIR_ROWS,
};

describeFlow('the flow of a TV: every state ends or has a way out', TABLE, ['status:hibernating']);
