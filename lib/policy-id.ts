import {createHash} from 'node:crypto';
import type {Configuration} from './configuration';
export const configurationId=(config:Configuration)=>'selection-'+createHash('sha256').update(JSON.stringify([config.providerId,config.primaryModel,config.profile,config.autoEnabled])).digest('hex').slice(0,40);
