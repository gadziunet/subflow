import {renderJobs} from './history.mjs';

export function render(container) {
  return renderJobs(container, 'queue');
}
