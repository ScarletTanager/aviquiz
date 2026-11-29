import {t} from './i18n.mjs';
export function apiFailure(response,body,fallback){
 const code=/^AQ-[A-Z]+-[0-9]{3}$/.test(body?.code||'')?body.code:null;
 const candidate=body?.requestId||response.headers?.get('x-request-id');
 const reference=/^[a-f0-9-]{36}$/.test(candidate||'')?candidate:null;
 const message=typeof body?.error==='string'?body.error:fallback;
 const error=new Error(code&&reference?t('common:requestFailureReference',{message,code,reference}):message);
 error.publicMessage=true;return error;
}
