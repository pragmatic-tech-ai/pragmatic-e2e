import type { ApiAnswer } from '../wire/wire-types.js'

/** A JSON API answering `ApiAnswer`s: the owner's tenant API session or the operator API. */
export interface ILoopApi
{
    Call(method: string, path: string, body?: unknown): Promise<ApiAnswer>
}

/** Turns a non-success answer into an error naming the operation, the status and the server's own error text (never a secret). */
export class LoopApiAnswers
{
    private static readonly ErrorKey = 'error'
    private static readonly FailedSuffix = ' failed: status '
    private static readonly DetailSep = ': '
    private static readonly SuccessFloor = 200
    private static readonly SuccessCeiling = 300

    public static Require(answer: ApiAnswer, operation: string): ApiAnswer
    {
        const A = LoopApiAnswers
        if (answer.status >= A.SuccessFloor && answer.status < A.SuccessCeiling)
        {
            return answer
        }
        const error = answer.body?.[A.ErrorKey]
        throw new Error(operation + A.FailedSuffix + String(answer.status) + (typeof error === 'string' ? A.DetailSep + error : ''))
    }
}
