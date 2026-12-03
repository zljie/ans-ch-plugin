export function installDesktopExtensionHost(){return {modules:{waitFor:async(_,signal)=>({signal,load:async()=>({namespace:await import('/page/index.mjs')}),report(){}})}};}
