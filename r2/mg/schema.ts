import { z } from 'zod';
import { LayerSchema } from './model.js';
console.log(JSON.stringify(z.toJSONSchema(LayerSchema, { io: 'input' }), null, 2));
