import {buildAll} from './build.ts';
import {packageTestArguments, testElectron} from './testHelpers.ts';
import {runIfMain} from './workspace.ts';

await runIfMain(import.meta.url, async () => {
  await buildAll({interfaceBuild: false});
  return testElectron(false, packageTestArguments());
});
