import { App } from 'aws-cdk-lib';
import { QuickSightStack } from '../../../src';
import { app } from './app';

const cdkApp = new App();
new QuickSightStack(cdkApp, 'QuickSight', {
  app,
  env: { account: '123456789012', region: 'us-east-1' },
});
