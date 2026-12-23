import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test} from '@playwright/test';
import {recordBrowserRuntime} from '../helpers/browser-runtime.mjs';
test('matrix records the actual independent engine and required wallet runtime',async({page,browser,browserName},info)=>{
 await loadTradingPage(page);await recordBrowserRuntime(page,browser,browserName,info);
});
