// k6 run load.js          an open model: requests arrive at a fixed rate whether or not the system keeps up.
// The edge allows 60 requests a minute per client. Lift that first, or you only test the limiter (README.md).
// PATH_=/api/debug/burn?ms=20  uses CPU     PATH_=/api/debug/hold?ms=200  holds a database connection
import http from 'k6/http';
import { check } from 'k6';
const rate = Number(__ENV.RATE || 20);
export const options = {
  scenarios: { steady: { executor: 'constant-arrival-rate', rate, timeUnit: '1s', duration: __ENV.FOR || '40s',
    preAllocatedVUs: 50, maxVUs: 300 } },
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<300'] },
};
export default function () {
  const r = http.get(`http://localhost:9088${__ENV.PATH_ || '/api/debug/burn?ms=20'}`, { headers: { Host: 'shop.localhost' }, timeout: '5s' });
  check(r, { 'status 200': (x) => x.status === 200 });
}
