import {defineRpcContract} from '@get-bb/plugin-sdk';
import {z} from 'zod';
import {downshiftStateSchema,downshiftSetSchema} from './state';
import {catalogSchema,configurationSchema} from './configuration';

const setupSchema=z.object({executionSupported:z.boolean(),configuration:configurationSchema.nullable()});
export const rpcContract=defineRpcContract({
 economy_state:{input:z.null(),output:downshiftStateSchema},
 economy_set:{input:downshiftSetSchema,output:downshiftStateSchema},
 economy_configuration:{input:z.null(),output:setupSchema},
 economy_catalog:{input:z.object({providerId:z.string().max(64).nullable()}),output:catalogSchema},
 economy_configure:{input:configurationSchema,output:setupSchema},
});
