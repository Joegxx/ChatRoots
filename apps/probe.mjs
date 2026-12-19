import { workerData, parentPort } from 'node:worker_threads'
import { probe } from './instances.mjs'
parentPort.postMessage(await probe(workerData.options, workerData.id))
