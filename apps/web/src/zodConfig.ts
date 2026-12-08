import { z } from 'zod';

// zod probes eval support with Function('') when the first object schema is built, which the CSP
// blocks and reports. This module must be imported before anything that defines schemas.
z.config({ jitless: true });
