import * as z from 'zod'

export const ReviewedFlag = z.object({ id: z.string(), reviewed: z.boolean() }).meta({ id: 'ReviewedFlag' })

export const ViewedMark = z.union([z.object({ path: z.string(), viewed: z.boolean() }), z.object({ paths: z.array(z.string()), viewed: z.boolean() })]).describe('What a Viewed mark was set on, named as the request named it').meta({ id: 'ViewedMark' })
