use super::model::{SourceAudioFormatHint, SourceAudioReader, SourceReadProgress};
use crate::error::SourceError;
use std::path::Path;

pub(super) async fn open(
    path: &Path,
    mut format_hint: SourceAudioFormatHint,
) -> anyhow::Result<SourceAudioReader> {
    let open_error = |source| SourceError::OpenFile {
        path: path.to_path_buf(),
        source,
    };

    // 检查存在性&是否为文件
    let metadata = tokio::fs::metadata(path).await.map_err(open_error)?;
    if !metadata.is_file() {
        return Err(SourceError::NotAFile(path.to_path_buf()).into());
    }

    let file = tokio::fs::File::open(path)
        .await
        .map_err(open_error)?
        .into_std()
        .await;

    //这里既然有path，那么检查一下，如果没有填extension，尝试从path中提取
    format_hint.try_extension_from_path(path);

    Ok(SourceAudioReader {
        media_source: Box::new(file),
        format_hint,
        // 本地文件全部可读，进度条直接展示为整段已缓冲
        progress: Some(SourceReadProgress::complete(metadata.len())),
    })
}
