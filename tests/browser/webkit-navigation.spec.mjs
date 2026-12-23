import {test,expect} from '@playwright/test';
test('static app initializes beyond the observed 64-window navigation boundary',async({browser,baseURL})=>{
 // The reproduced native-window stall starts at window 64; retain the original test budget.
 for(let i=0;i<65;i++){
  const context=await browser.newContext({baseURL});
  try{const page=await context.newPage();await page.goto('/');await expect(page.getByRole('heading',{name:'Purity Protocol Lab',exact:true})).toBeVisible();if(i===64)await expect(page.locator('#status')).toHaveText('WASM ready · no services connected');}
  finally{await context.close();}
 }
});
