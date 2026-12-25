import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { installerName, installerPlatforms, upstreamRepository, type UpdateStatus } from '../shared/releases';
import { useResource } from './data';
import { Button } from './material';

function useUpdates() {
    return useResource<UpdateStatus>('updates', '/api/admin/updates');
}

export function UpdateNotice({ details }: { details: string }) {
    const { t } = useTranslation();
    const { data } = useUpdates();
    return data?.status === 'available' ? <div className="notice">
        <span role="status">{t('updates.available', { version: data.availableVersion })}</span>
        {' '}<Link to={details}>{t('updates.details')}</Link>
    </div> : null;
}

export function VersionUpdates() {
    const { t } = useTranslation();
    const { data, isPending, isFetching, refetch } = useUpdates();
    const status = data?.status ?? (isPending ? 'checking' : 'unavailable');
    return <>
        <div className="page-heading"><div><h1>{t('updates.title')}</h1></div></div>
        <section className="card">
            <div className="card-body stack-form">
                {data && <p>{t('updates.installed', { version: data.currentVersion })}{data.currentCommit && <> · <code>{data.currentCommit.slice(0, 12)}</code></>}</p>}
                <p role="status">{t(`updates.${status}`, { version: data?.availableVersion })}</p>
                {status === 'unavailable' && <div><Button className="secondary" busy={isFetching} onClick={() => { void refetch(); }}>{t('tryAgain')}</Button></div>}
                {data?.workerName && <p>Worker · <code>{data.workerName}</code></p>}
                {data?.status === 'available' && data.availableVersion && <>
                    <p>{t('updates.instructions')}</p>
                    <ul>{Object.entries(installerPlatforms).map(([platform, label]) => <li key={platform}>
                        <a rel="noreferrer" href={`https://github.com/${upstreamRepository}/releases/download/v${data.availableVersion}/${installerName(data.availableVersion!, platform)}`}>{label}</a>
                    </li>)}</ul>
                </>}
                {data?.releaseUrl && <p><a href={data.releaseUrl}>{t('updates.releaseNotes')}</a></p>}
            </div>
        </section>
    </>;
}
